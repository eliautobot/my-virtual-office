// High – Voxel reconstructs the original block faces from the baked atlas.
// High – Smooth uses continuous surfaces and normals, with that same face
// mesher for extensions without a dedicated form. Layout and rig stay shared.
// It takes the same per-frame item list (S.collect), the same
// camera (turn, pitch, zoom, pan: overlays, tags, bubbles and picking line up
// exactly) and the same light environment (hour, weather, night lamps).
//
// Look: a warm diorama. Sun + sky / bounce ambient, soft shadow map (PCF),
// per-corner voxel ambient occlusion, lamp / screen / TV point lights, glowing
// screens and lamps (bloom), tilt-shift depth of field, filmic tone map, a
// warm grade, vignette and FXAA. Rendered at device resolution with a pixel
// budget so it stays light on laptops.
(function () {
    'use strict';
    var S = window.VOStack = window.VOStack || {};
    var LAYER = 1024;                      // must match stack-gl.js
    var MATIDX = { 255: 0, 250: 1, 245: 2, 240: 3, 235: 4, 230: 5 };   // SOLID EMIT SCREEN GLASS SHINY SOFT
    var SHADOW_PAD = 0.6;

    // ---------------------------------------------------------------- shaders
    var COMMON_PROJ =
        'uniform vec4 u_cam;\n' +      // centre x, y, cos yaw, sin yaw
        'uniform vec4 u_proj;\n' +     // squash, spacing, scale (fbo px per world px), -
        'uniform vec4 u_view;\n' +     // fbo w, h, centre x, y (fbo px)
        'vec4 projectW(vec3 w) {\n' +
        '  vec2 d = w.xy - u_cam.xy;\n' +
        '  vec2 v = vec2(d.x * u_cam.z - d.y * u_cam.w, d.x * u_cam.w + d.y * u_cam.z);\n' +
        '  vec2 sp = vec2(v.x, v.y * u_proj.x - w.z * u_proj.y) * u_proj.z + u_view.zw;\n' +
        '  float depth = v.y * u_proj.y + w.z * u_proj.x;\n' +
        '  return vec4(sp.x / u_view.x * 2.0 - 1.0, 1.0 - sp.y / u_view.y * 2.0, clamp(-depth / 8192.0, -1.0, 1.0), 1.0);\n' +
        '}\n';

    var VS_MESH = '#version 300 es\n' +
        'precision highp float;\n' +
        'layout(location=0) in vec4 a_pos;\n' +     // local x, y, z (voxel units), normal index + 8 * material
        'layout(location=2) in vec3 a_normal;\n' +
        'layout(location=1) in vec4 a_col;\n' +     // rgb, ao (0..1)
        COMMON_PROJ +
        'uniform vec4 u_item;\n' +                   // world x, y, z, turn
        'uniform vec4 u_swayInfo;\n' +               // local z of slice 0, slices, samples, on
        'uniform vec2 u_sway[48];\n' +
        'uniform int u_shadowPass;\n' +
        'uniform mat4 u_lightMat;\n' +
        'out vec3 v_world;\n' +
        'out vec3 v_n;\n' +
        'out vec3 v_col;\n' +
        'out float v_ao;\n' +
        'flat out int v_mat;\n' +
        'out vec3 v_lp;\n' +                       // local voxel position (texture look-up)
        'flat out vec3 v_nl;\n' +
        'const vec3 NRM[6] = vec3[6](vec3(1.0, 0.0, 0.0), vec3(-1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, -1.0, 0.0), vec3(0.0, 0.0, 1.0), vec3(0.0, 0.0, -1.0));\n' +
        'void main() {\n' +
        '  int pk = int(a_pos.w + 0.5);\n' +
        '  int ni = pk - (pk / 8) * 8;\n' +
        '  v_mat = pk / 8;\n' +
        '  vec3 lp = a_pos.xyz;\n' +
        '  v_lp = lp;\n' +
        '  v_nl = NRM[pk - (pk / 8) * 8];\n' +
        '  if (u_swayInfo.w > 0.5) {\n' +
        '    float k = clamp(lp.z - u_swayInfo.x, 0.0, u_swayInfo.y - 1.0) / max(1.0, u_swayInfo.y - 1.0) * (u_swayInfo.z - 1.0);\n' +
        '    int i0 = int(floor(k)); int i1 = min(i0 + 1, int(u_swayInfo.z) - 1);\n' +
        '    lp.xy += mix(u_sway[i0], u_sway[i1], fract(k));\n' +
        '  }\n' +
        '  float c = cos(u_item.w), s = sin(u_item.w);\n' +
        '  vec3 w = vec3(u_item.xy + vec2(lp.x * c - lp.y * s, lp.x * s + lp.y * c), u_item.z + lp.z);\n' +
        '  vec3 n0 = dot(a_normal,a_normal)>0.01 ? a_normal : NRM[ni];\n' +
        '  v_n = vec3(n0.x * c - n0.y * s, n0.x * s + n0.y * c, n0.z);\n' +
        '  v_world = w;\n' +
        '  v_col = a_col.rgb;\n' +
        '  v_ao = a_col.a;\n' +
        '  gl_Position = u_shadowPass == 1 ? u_lightMat * vec4(w, 1.0) : projectW(w);\n' +
        '}\n';

    var LIGHTING =
        'precision highp sampler2DShadow;\n' +
        'uniform sampler2DShadow u_shadow;\n' +
        'uniform mat4 u_lightMat;\n' +
        'uniform vec2 u_shadowTexel;\n' +
        'uniform vec3 u_sunL;\n' +                   // toward the sun
        'uniform vec3 u_sunCol;\n' +
        'uniform vec3 u_skyCol;\n' +
        'uniform vec3 u_gndCol;\n' +
        'uniform vec3 u_fill;\n' +                   // warm interior fill (ceiling lights)
        'uniform vec3 u_viewV;\n' +                  // toward the viewer
        'uniform int u_nLights;\n' +
        'uniform vec4 u_lights[16];\n' +
        'uniform vec4 u_lightCol[16];\n' +
        'float shadowAt(vec3 w, vec3 n) {\n' +
        '  vec4 p = u_lightMat * vec4(w + n * ' + SHADOW_PAD.toFixed(2) + ', 1.0);\n' +
        '  vec3 q = p.xyz * 0.5 + 0.5;\n' +
        '  if (q.x <= 0.0 || q.y <= 0.0 || q.x >= 1.0 || q.y >= 1.0) return 1.0;\n' +
        '  float acc = 0.0;\n' +
        '  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)\n' +
        '    acc += texture(u_shadow, vec3(q.xy + vec2(float(x), float(y)) * u_shadowTexel * 1.25, q.z - 0.0012));\n' +
        '  return acc / 9.0;\n' +
        '}\n' +
        'vec3 pointLights(vec3 w, vec3 n) {\n' +
        '  vec3 sum = vec3(0.0);\n' +
        '  for (int i = 0; i < 16; i++) {\n' +
        '    if (i >= u_nLights) break;\n' +
        '    vec3 L = u_lights[i].xyz - w;\n' +
        '    float dist = length(L);\n' +
        '    float f = clamp(1.0 - dist / u_lights[i].w, 0.0, 1.0);\n' +
        '    if (f <= 0.0) continue;\n' +
        '    float nd = max(0.12, dot(n, L / max(dist, 0.001)) * 0.85 + 0.15);\n' +
        '    sum += u_lightCol[i].rgb * u_lightCol[i].a * f * f * nd;\n' +
        '  }\n' +
        '  return sum;\n' +
        '}\n';

    var FS_MESH = '#version 300 es\n' +
        'precision highp float;\n' +
        LIGHTING +
        'uniform vec4 u_obj;\n' +                    // id, alpha, tint amount, desaturate
        'uniform vec3 u_tint;\n' +
        'uniform float u_screen;\n' +
        'uniform float u_time;\n' +
        'uniform float u_night;\n' +
        'uniform vec3 u_ambient;\n' +                // the hour's tint (night is blue)
        'uniform vec4 u_sky0;\n' +
        'uniform vec4 u_sky1;\n' +
        'in vec3 v_world;\n' +
        'in vec3 v_n;\n' +
        'in vec3 v_col;\n' +
        'in float v_ao;\n' +
        'flat in int v_mat;\n' +
        'in vec3 v_lp;\n' +
        'flat in vec3 v_nl;\n' +
        'uniform highp sampler3D u_vox;\n' +
        'uniform vec4 u_voxOrigin;\n' +             // local x, y, z of texel 0, textured (1) or not
        'layout(location=0) out vec4 o_color;\n' +
        'layout(location=1) out vec4 o_id;\n' +
        'float bayer4(vec2 p) {\n' +
        '  int x = int(mod(p.x, 4.0)), y = int(mod(p.y, 4.0));\n' +
        '  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);\n' +
        '  return (float(m[x + y * 4]) + 0.5) / 16.0;\n' +
        '}\n' +
        'float h21(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }\n' +
        'vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }\n' +
        'void main() {\n' +
        '  if (u_obj.y < 0.999 && bayer4(gl_FragCoord.xy) >= u_obj.y) discard;\n' +
        '  vec3 n = normalize(v_n);\n' +
        '  vec3 vcol = v_col;\n' +
        '  if (v_mat == 8) {\n' +
        '    vcol=texture(u_vox,vec3(v_col.rg,0.5)).rgb;\n' +
        '  } else if (u_voxOrigin.w > 0.5) {\n' +
        '    ivec3 vc = ivec3(floor(v_lp - v_nl * 0.5 - u_voxOrigin.xyz));\n' +
        '    vc = clamp(vc, ivec3(0), textureSize(u_vox, 0) - 1);\n' +
        '    vcol = texelFetch(u_vox, vc, 0).rgb;\n' +
        '  }\n' +
        '  if (v_mat == 6) {\n' +
        '    float u = v_lp.y + 0.6*v_lp.z + 0.25*sin(v_lp.x*.17+v_lp.y*.43) + .55*sin(v_lp.x*.071);\n' +
        '    vcol *= 1.0 + (0.035*sin(u*3.9) + 0.018*cos(u*8.0) + 0.024*sin(u*1.57)) * (1.0-smoothstep(0.25,1.8,fwidth(u)));\n' +
        '  }\n' +
        '  vec3 base = lin(vcol);\n' +
        '  bool glow = false;\n' +
        '  vec3 rgb;\n' +
        '  float ao = mix(0.38, 1.0, v_ao);\n' +
        '  if(v_mat==8){rgb=lin(vcol)*1.16;glow=true;} else if (v_mat == 3) {\n' +                     // window glass: the sky of the hour
        '    float h = clamp(v_world.z / 70.0, 0.0, 1.0);\n' +
        '    vec3 sky = mix(u_sky0.rgb, u_sky1.rgb, h);\n' +
        '    if (u_sky1.a > 0.5 && h21(floor(v_world.xy * 0.5) + floor(v_world.z)) > 0.985) sky = vec3(0.9, 0.92, 1.0);\n' +
        '    if (u_sky0.a > 0.5) { float r = fract((v_world.x * 0.37 + v_world.z * 0.9 + u_time * 9.0) / 7.0); if (r < 0.12) sky = mix(sky, vec3(0.75, 0.85, 1.0), 0.6); }\n' +
        '    rgb = lin(mix(sky, vcol, 0.15)) * 1.35;\n' +
        '    glow = true;\n' +
        '  } else if (v_mat == 2 && u_screen > 0.5) {\n' +   // a live display
        '    vec3 sc;\n' +
        '    if (u_screen < 1.5) {\n' +
        '      float zr = floor(v_world.z - 0.001);\n' +
        '      float idn = floor(u_obj.x);\n' +
        '      float tick = floor(u_time * 0.9 + h21(vec2(idn, 7.0)) * 10.0);\n' +
        '      float line = floor(zr * 0.5) - tick;\n' +
        '      float len = h21(vec2(line, idn)) * 0.7 + 0.25;\n' +
        '      float colx = fract(abs(v_world.x + v_world.y) / 26.0);\n' +
        '      bool on = mod(zr, 2.0) < 1.0 && colx < len && h21(vec2(line, idn + 5.0)) > 0.12;\n' +
        '      sc = vec3(0.07, 0.12, 0.26);\n' +
        '      if (on) sc = mix(vec3(0.45, 0.85, 1.0), vec3(0.6, 1.0, 0.6), step(0.6, h21(vec2(line, 3.0))));\n' +
        '    } else if (u_screen < 2.5) sc = vec3(0.16, 0.30, 0.55) + 0.05 * sin(u_time + v_world.x * 0.2);\n' +
        '    else { float k = 0.5 + 0.5 * sin(u_time * 0.7 + v_world.x * 0.15 + v_world.z * 0.2); sc = mix(vec3(0.95, 0.45, 0.25), vec3(0.25, 0.55, 0.95), k); }\n' +
        '    rgb = lin(sc) * (1.6 + u_night * 1.2);\n' +
        '    glow = true;\n' +
        '  } else if (v_mat == 1) {\n' +              // lamp shades, LEDs
        '    rgb = base * (1.3 + u_night * 2.2);\n' +
        '    glow = true;\n' +
        '  } else {\n' +
        '    if (v_mat == 2) base *= 0.35;\n' +       // a display that is off: dark glass
        '    float ndl = dot(n, u_sunL);\n' +
        '    float wrap = v_mat == 5 ? 0.35 : 0.0;\n' +   // fabric, leaves, hair: soft wrap light
        '    float sun = max(0.0, (ndl + wrap) / (1.0 + wrap));\n' +
        '    float sh = sun > 0.0 ? shadowAt(v_world, n) : 0.0;\n' +
        '    vec3 hemi = mix(u_gndCol, u_skyCol, n.z * 0.5 + 0.5);\n' +
        '    vec3 light = u_sunCol * sun * sh + (hemi + u_fill) * ao;\n' +
        '    light += pointLights(v_world, n) * mix(0.6, 1.0, ao);\n' +
        '    rgb = base * light * u_ambient;\n' +
        '    float rim = pow(1.0 - max(0.0, dot(n, u_viewV)), 3.0);\n' +
        '    rgb += base * rim * 0.12 * u_ambient * u_skyCol;\n' +
        '    if (v_mat == 4 || v_mat == 6 || v_mat == 7) {\n' +                    // metal, gloss
        '      vec3 hv = normalize(u_sunL + u_viewV);\n' +
        '      rgb += u_sunCol * pow(max(0.0, dot(n, hv)), v_mat==4 ? 40.0 : 24.0) * (v_mat==4 ? .6 : .11) * sh;\n' +
        '    }\n' +
        '  }\n' +
        '  float desat = u_obj.w;\n' +
        '  if (desat > 0.0) { float l = dot(rgb, vec3(0.3, 0.59, 0.11)); rgb = mix(rgb, vec3(l) * vec3(0.92, 0.95, 1.05), desat); }\n' +
        '  if (u_obj.z > 0.0) rgb = mix(rgb, lin(u_tint), u_obj.z);\n' +
        '  o_color = vec4(rgb, 1.0);\n' +
        '  float id = u_obj.x;\n' +
        '  o_id = vec4(mod(id, 256.0) / 255.0, mod(floor(id / 256.0), 256.0) / 255.0, floor(id / 65536.0) / 255.0, glow ? 1.0 : 0.6);\n' +
        '}\n';

    var FS_SHADOW = '#version 300 es\n' +
        'precision mediump float;\n' +
        'uniform vec4 u_obj;\n' +
        'void main() { if (u_obj.y < 0.5) discard; }\n';

    // The floor: the office floor art (+ gathering decals) on z = 0, lit and shadowed.
    var VS_FLOOR = '#version 300 es\n' +
        'precision highp float;\n' +
        'layout(location=0) in vec2 a_corner;\n' +
        COMMON_PROJ +
        'uniform vec4 u_rect;\n' +
        'uniform vec4 u_texRect;\n' +
        'out vec2 v_tc;\n' +
        'out vec3 v_world;\n' +
        'void main() {\n' +
        '  vec2 w = u_rect.xy + a_corner * u_rect.zw;\n' +
        '  v_world = vec3(w, 0.0);\n' +
        '  v_tc = u_texRect.xy + a_corner * u_texRect.zw;\n' +
        '  vec4 p = projectW(v_world);\n' +
        '  p.z += 0.0004;\n' +                         // just behind anything standing on it
        '  gl_Position = p;\n' +
        '}\n';
    var FS_FLOOR = '#version 300 es\n' +
        'precision highp float;\n' +
        LIGHTING +
        'uniform sampler2D u_tex;\n' +
        'uniform sampler2D u_decal;\n' +
        'uniform float u_hasDecal;\n' +
        'uniform vec3 u_ambient;\n' +
        'uniform float u_mul;\n' +
        'uniform sampler2D u_height;\n' +           // the office seen straight down: depth -> height
        'uniform mat4 u_topMat;\n' +
        'uniform vec2 u_topZ;\n' +                  // height = x - depth * y
        'in vec2 v_tc;\n' +
        'in vec3 v_world;\n' +
        'layout(location=0) out vec4 o_color;\n' +
        'layout(location=1) out vec4 o_id;\n' +
        // crisp texels when magnified, no shimmer when minified ("sharp bilinear")
        'vec4 sharp(sampler2D t, vec2 uv) {\n' +
        '  vec2 sz = vec2(textureSize(t, 0));\n' +
        '  vec2 p = uv * sz;\n' +
        '  vec2 f = fract(p) - 0.5;\n' +
        '  vec2 fw = max(fwidth(p), vec2(1e-4));\n' +
        '  p = floor(p) + 0.5 + clamp(f / fw, -0.5, 0.5);\n' +
        '  return texture(t, p / sz);\n' +
        '}\n' +
        'float heightAt(vec2 w) {\n' +
        '  vec4 p = u_topMat * vec4(w, 0.0, 1.0);\n' +
        '  vec2 uv = p.xy * 0.5 + 0.5;\n' +
        '  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return 0.0;\n' +
        '  return max(0.0, u_topZ.x - texture(u_height, uv).r * u_topZ.y);\n' +
        '}\n' +
        // contact shade: how much of the sky over this floor point the things around it hide
        'float floorAO(vec2 w) {\n' +
        '  float occ = 0.0;\n' +
        '  float hc = heightAt(w);\n' +
        '  occ += hc > 1.0 ? clamp(0.55 - hc / 260.0, 0.25, 0.55) * 1.6 : 0.0;\n' +   // under a desk / table
        '  for (int i = 0; i < 8; i++) {\n' +
        '    float a = float(i) * 0.785398 + 0.39;\n' +
        '    vec2 d = vec2(cos(a), sin(a));\n' +
        '    for (int j = 0; j < 3; j++) {\n' +
        '      float r = j == 0 ? 3.0 : (j == 1 ? 8.0 : 16.0);\n' +
        '      float h = heightAt(w + d * r);\n' +
        '      occ += clamp(h / (r * 2.2), 0.0, 1.0) * (j == 0 ? 0.5 : (j == 1 ? 0.33 : 0.2));\n' +
        '    }\n' +
        '  }\n' +
        '  return 1.0 - clamp(occ / 6.0, 0.0, 0.72);\n' +
        '}\n' +
        'void main() {\n' +
        '  vec4 c = sharp(u_tex, v_tc);\n' +
        '  if (c.a < 0.01) discard;\n' +
        '  vec3 base = pow(c.rgb, vec3(2.2));\n' +
        '  if (u_hasDecal > 0.5) { vec4 d = texture(u_decal, v_tc); base = mix(base, pow(d.rgb, vec3(2.2)), d.a); }\n' +
        '  vec3 n = vec3(0.0, 0.0, 1.0);\n' +
        '  float sun = max(0.0, dot(n, u_sunL));\n' +
        '  float sh = shadowAt(v_world, n);\n' +
        '  float ao = floorAO(v_world.xy);\n' +
        '  vec3 light = u_sunCol * sun * sh * mix(0.7, 1.0, ao) + (u_skyCol + u_fill) * ao + pointLights(v_world, n) * 1.1 * mix(0.5, 1.0, ao);\n' +
        '  vec3 rgb = base * light * u_ambient * u_mul;\n' +
        '  o_color = vec4(rgb, 1.0);\n' +
        '  o_id = vec4(0.0, 0.0, 0.0, 0.2);\n' +
        '}\n';

    var VS_POST = '#version 300 es\n' +
        'layout(location=0) in vec2 a_corner;\n' +
        'out vec2 v_tc;\n' +
        'void main() { v_tc = a_corner; gl_Position = vec4(a_corner * 2.0 - 1.0, 0.0, 1.0); }\n';
    // bloom: the bright part, a quarter size
    var FS_BRIGHT = '#version 300 es\n' +
        'precision highp float;\n' +
        'uniform sampler2D u_src;\n' +
        'uniform sampler2D u_id;\n' +
        'uniform vec2 u_px;\n' +                     // source texel
        'uniform float u_thresh;\n' +
        'in vec2 v_tc;\n' +
        'out vec4 o;\n' +
        'void main() {\n' +
        '  vec3 acc = vec3(0.0);\n' +
        '  for (int y = -1; y <= 1; y += 2) for (int x = -1; x <= 1; x += 2) {\n' +
        '    vec2 tc = v_tc + vec2(float(x), float(y)) * u_px;\n' +
        '    vec3 c = texture(u_src, tc).rgb;\n' +
        '    float g = texture(u_id, tc).a > 0.9 ? 1.0 : 0.35;\n' +   // glowing materials bloom most
        '    float l = max(c.r, max(c.g, c.b));\n' +
        '    acc += c * g * max(0.0, l - u_thresh) / max(l, 1e-4);\n' +
        '  }\n' +
        '  o = vec4(acc * 0.25, 1.0);\n' +
        '}\n';
    var FS_BLUR = '#version 300 es\n' +
        'precision highp float;\n' +
        'uniform sampler2D u_src;\n' +
        'uniform vec2 u_dir;\n' +
        'in vec2 v_tc;\n' +
        'out vec4 o;\n' +
        'void main() {\n' +
        '  float w[5] = float[5](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);\n' +
        '  vec3 c = texture(u_src, v_tc).rgb * w[0];\n' +
        '  for (int i = 1; i < 5; i++) { c += texture(u_src, v_tc + u_dir * float(i)).rgb * w[i]; c += texture(u_src, v_tc - u_dir * float(i)).rgb * w[i]; }\n' +
        '  o = vec4(c, 1.0);\n' +
        '}\n';
    // depth of field (tilt-shift around the focus plane) + bloom + tone map + grade
    var FS_COMPOSE = '#version 300 es\n' +
        'precision highp float;\n' +
        'uniform sampler2D u_col;\n' +
        'uniform sampler2D u_depth;\n' +
        'uniform sampler2D u_bloom;\n' +
        'uniform vec2 u_px;\n' +
        'uniform vec4 u_dof;\n' +                    // focus depth, in-focus half range, px of blur per world px of depth, max px
        'uniform float u_bloomK;\n' +
        'uniform float u_exposure;\n' +
        'uniform float u_vignette;\n' +
        'uniform vec3 u_grade;\n' +                  // shadows lift tint
        'in vec2 v_tc;\n' +
        'out vec4 o;\n' +
        'float depthAt(vec2 tc) { return (1.0 - 2.0 * texture(u_depth, tc).r) * 8192.0; }\n' +
        'float cocAt(vec2 tc) {\n' +
        '  float d = depthAt(tc);\n' +
        '  return clamp((abs(d - u_dof.x) - u_dof.y) * u_dof.z, 0.0, u_dof.w);\n' +
        '}\n' +
        'vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }\n' +
        'void main() {\n' +
        '  vec4 c = texture(u_col, v_tc);\n' +
        '  if (u_dof.w > 0.0) {\n' +
        '    float coc = cocAt(v_tc);\n' +
        '    if (coc > 0.5) {\n' +
        '      vec4 acc = c; float wsum = 1.0;\n' +
        '      const float GA = 2.39996323;\n' +
        '      for (int i = 1; i < 24; i++) {\n' +
        '        float r = sqrt(float(i) / 24.0) * coc;\n' +
        '        float a = float(i) * GA;\n' +
        '        vec2 tc = v_tc + vec2(cos(a), sin(a)) * r * u_px;\n' +
        '        float tcoc = cocAt(tc);\n' +
        '        float w = smoothstep(r - 1.0, r + 0.5, max(tcoc, coc * 0.5));\n' +   // a sharp neighbour does not smear in
        '        acc += texture(u_col, tc) * w; wsum += w;\n' +
        '      }\n' +
        '      c = acc / wsum;\n' +
        '    }\n' +
        '  }\n' +
        '  float a = clamp(c.a, 0.0, 1.0);\n' +
        '  vec3 rgb = a > 0.0 ? c.rgb / a : vec3(0.0);\n' +
        '  vec3 bl = texture(u_bloom, v_tc).rgb * u_bloomK;\n' +
        '  vec3 t = aces(rgb * u_exposure + bl);\n' +
        '  t = pow(t, vec3(1.0 / 2.2));\n' +
        '  t = mix(t * u_grade, t, t);\n' +            // darks lean warm/cool by the grade, lights stay clean
        '  vec2 q = v_tc - 0.5;\n' +
        '  t *= 1.0 - u_vignette * dot(q, q) * 1.6;\n' +
        // past the office edge only the glow shows (premultiplied)
        '  vec3 g = pow(aces(bl), vec3(1.0 / 2.2));\n' +
        '  float ga = clamp(max(g.r, max(g.g, g.b)), 0.0, 1.0) * (1.0 - a);\n' +
        '  o = vec4(t * a + g * (1.0 - a), a + ga);\n' +
        '}\n';
    // FXAA (compact 3.11-style), premultiplied in and out
    var FS_FXAA = '#version 300 es\n' +
        'precision highp float;\n' +
        'uniform sampler2D u_src;\n' +
        'uniform vec2 u_px;\n' +
        'in vec2 v_tc;\n' +
        'out vec4 o;\n' +
        'float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }\n' +
        'void main() {\n' +
        '  vec4 cM = texture(u_src, v_tc);\n' +
        '  float lM = lum(cM.rgb) + cM.a * 0.25;\n' +
        '  vec4 cNW = texture(u_src, v_tc + vec2(-1.0, -1.0) * u_px), cNE = texture(u_src, v_tc + vec2(1.0, -1.0) * u_px);\n' +
        '  vec4 cSW = texture(u_src, v_tc + vec2(-1.0, 1.0) * u_px), cSE = texture(u_src, v_tc + vec2(1.0, 1.0) * u_px);\n' +
        '  float lNW = lum(cNW.rgb) + cNW.a * 0.25, lNE = lum(cNE.rgb) + cNE.a * 0.25, lSW = lum(cSW.rgb) + cSW.a * 0.25, lSE = lum(cSE.rgb) + cSE.a * 0.25;\n' +
        '  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));\n' +
        '  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));\n' +
        '  if (lMax - lMin < max(0.04, lMax * 0.125)) { o = cM; return; }\n' +
        '  vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), ((lNW + lSW) - (lNE + lSE)));\n' +
        '  float red = max((lNW + lNE + lSW + lSE) * 0.03125, 1.0 / 128.0);\n' +
        '  float rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + red);\n' +
        '  dir = clamp(dir * rcp, vec2(-8.0), vec2(8.0)) * u_px;\n' +
        '  vec4 a = 0.5 * (texture(u_src, v_tc + dir * (1.0 / 3.0 - 0.5)) + texture(u_src, v_tc + dir * (2.0 / 3.0 - 0.5)));\n' +
        '  vec4 b = a * 0.5 + 0.25 * (texture(u_src, v_tc + dir * -0.5) + texture(u_src, v_tc + dir * 0.5));\n' +
        '  float lB = lum(b.rgb) + b.a * 0.25;\n' +
        '  o = (lB < lMin || lB > lMax) ? a : b;\n' +
        '}\n';

    // ---------------------------------------------------------------- GL helpers
    function compile(gl, type, src) {
        var sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('[stack-hi] shader: ' + gl.getShaderInfoLog(sh));
        return sh;
    }
    function program(gl, vs, fs) {
        var p = gl.createProgram();
        gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
        gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('[stack-hi] link: ' + gl.getProgramInfoLog(p));
        var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (var i = 0; i < n; i++) { var info = gl.getActiveUniform(p, i), name = info.name.replace(/\[0\]$/, ''); u[name] = gl.getUniformLocation(p, info.name); }
        return { p: p, u: u };
    }
    function tex2d(gl, w, h, internal, fmt, type, filter) {
        var t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, fmt, type, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
    }
    function fboOf(gl, colors, depth) {
        var f = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        var bufs = [];
        colors.forEach(function (t, i) { gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0); bufs.push(gl.COLOR_ATTACHMENT0 + i); });
        if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
        gl.drawBuffers(bufs.length ? bufs : [gl.NONE]);
        if (!bufs.length) gl.readBuffer(gl.NONE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return f;
    }

    // ---------------------------------------------------------------- meshing
    // Atlas mesh (slices of one baked model) -> greedy-merged faces with
    // per-corner ambient occlusion. lim: only the slices below (cut-away walls).
    var _vox = new Uint32Array(1 << 16), _occ = null;
    function meshVoxels(atlas, m, lim, textured) {
        var w = m.w, d = m.d, n = lim, C = atlas.cpuC[m.layer];
        if (!C) return null;
        var N = w * d * n;
        if (_vox.length < N) _vox = new Uint32Array(N * 1.25 | 0);
        var vox = _vox;
        vox.fill(0, 0, N);
        var any = false;
        for (var k = 0; k < n; k++) {
            var sx = m.uv[2 * k], sy = m.uv[2 * k + 1];
            for (var y = 0; y < d; y++) {
                var row = ((sy + y) * LAYER + sx) * 4, o = w * (y + d * k);
                for (var x = 0; x < w; x++) {
                    var a = C[row + x * 4 + 3];
                    if (!a) continue;
                    var mi = MATIDX[a]; if (mi == null) mi = 0;
                    vox[o + x] = (C[row + x * 4] | (C[row + x * 4 + 1] << 8) | (C[row + x * 4 + 2] << 16) | ((mi + 1) << 24)) >>> 0;
                    any = true;
                }
            }
        }
        if (!any) return null;
        var dims = [w, d, n];
        // v0.17 perf: occupancy with a 1-voxel empty border (no bounds checks) and strides (no arrays per face)
        var W2 = w + 2, D2 = d + 2, PN = W2 * D2 * (n + 2);
        if (!_occ || _occ.length < PN) _occ = new Uint8Array(PN * 1.25 | 0);
        var occ = _occ; occ.fill(0, 0, PN);
        for (var oz = 0; oz < n; oz++) for (var oy = 0; oy < d; oy++) {
            var src = w * (oy + d * oz), dst = 1 + W2 * ((oy + 1) + D2 * (oz + 1));
            for (var ox = 0; ox < w; ox++) if (vox[src + ox] !== 0) occ[dst + ox] = 1;
        }
        var ST = [1, W2, W2 * D2];
        var pos = [], col = [], idx = [], vcount = 0;
        var maskK = new Uint32Array(Math.max(w * d, w * n, d * n)), maskA = new Uint8Array(maskK.length);
        var p = [0, 0, 0];
        for (var ax = 0; ax < 3; ax++) {
            var au = (ax + 1) % 3, av = (ax + 2) % 3, DU = dims[au], DV = dims[av];
            var su = ST[au], sv = ST[av], sa = ST[ax];
            for (var sgn = 1; sgn >= -1; sgn -= 2) {
                var nIdx = ax * 2 + (sgn > 0 ? 0 : 1);
                for (var i = 0; i < dims[ax]; i++) {
                    // floor-facing bottoms of things standing on z 0 are never seen
                    if (ax === 2 && sgn < 0 && m.oz + i <= 0) continue;
                    var any2 = false;
                    p[ax] = i;
                    for (var vv = 0; vv < DV; vv++) {
                        p[av] = vv;
                        for (var uu = 0; uu < DU; uu++) {
                            p[au] = uu;
                            var mi2 = uu + vv * DU;
                            maskK[mi2] = 0;
                            var val = vox[p[0] + w * (p[1] + d * p[2])];
                            if (!val) continue;
                            var qi = (p[0] + 1) + W2 * ((p[1] + 1) + D2 * (p[2] + 1)) + sgn * sa;
                            if (occ[qi]) continue;
                            // AO at the 4 corners, from the cells in front of the face
                            var aU0 = occ[qi - su], aU1 = occ[qi + su], aV0 = occ[qi - sv], aV1 = occ[qi + sv];
                            var c0 = (aU0 && aV0) ? 0 : 3 - (aU0 + aV0 + occ[qi - su - sv]);
                            var c1 = (aU1 && aV0) ? 0 : 3 - (aU1 + aV0 + occ[qi + su - sv]);
                            var c2 = (aU1 && aV1) ? 0 : 3 - (aU1 + aV1 + occ[qi + su + sv]);
                            var c3 = (aU0 && aV1) ? 0 : 3 - (aU0 + aV1 + occ[qi - su + sv]);
                            maskK[mi2] = textured ? (val & 0xff000000) >>> 0 : val;
                            maskA[mi2] = c0 | (c1 << 2) | (c2 << 4) | (c3 << 6);
                            any2 = true;
                        }
                    }
                    if (!any2) continue;
                    var plane = sgn > 0 ? i + 1 : i;
                    for (vv = 0; vv < DV; vv++) {
                        for (uu = 0; uu < DU;) {
                            var key = maskK[uu + vv * DU];
                            if (!key) { uu++; continue; }
                            var aok = maskA[uu + vv * DU];
                            var wq = 1;
                            while (uu + wq < DU && maskK[uu + wq + vv * DU] === key && maskA[uu + wq + vv * DU] === aok) wq++;
                            var hq = 1, done = false;
                            while (vv + hq < DV && !done) {
                                for (var t = 0; t < wq; t++) {
                                    var ii = uu + t + (vv + hq) * DU;
                                    if (maskK[ii] !== key || maskA[ii] !== aok) { done = true; break; }
                                }
                                if (!done) hq++;
                            }
                            // emit the quad
                            var corners = [[uu, vv], [uu + wq, vv], [uu + wq, vv + hq], [uu, vv + hq]];
                            var r = key & 255, g = (key >>> 8) & 255, b = (key >>> 16) & 255, mat = ((key >>> 24) & 255) - 1;
                            var aos = [];
                            for (var c = 0; c < 4; c++) {
                                var P = [0, 0, 0];
                                P[ax] = plane; P[au] = corners[c][0]; P[av] = corners[c][1];
                                pos.push(m.ox + P[0], m.oy + P[1], m.oz + P[2], nIdx + 8 * mat);
                                var aov = (aok >> (c * 2)) & 3;
                                aos.push(aov);
                                col.push(r, g, b, Math.round(aov * 85));
                            }
                            var v0 = vcount;
                            if (aos[0] + aos[2] < aos[1] + aos[3]) idx.push(v0 + 1, v0 + 2, v0 + 3, v0 + 1, v0 + 3, v0);
                            else idx.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
                            vcount += 4;
                            for (var hh = 0; hh < hq; hh++) for (t = 0; t < wq; t++) maskK[uu + t + (vv + hh) * DU] = 0;
                            uu += wq;
                        }
                    }
                }
            }
        }
        if (!vcount) return null;
        var out = { pos: new Int16Array(pos), col: new Uint8Array(col), idx: new Uint32Array(idx), verts: vcount, quads: vcount / 4 };
        if (textured) {
            // the colours as a w x d x n 3D texture (alpha: material index), read per fragment
            var tx = new Uint8Array(N * 4);
            for (var vi = 0; vi < N; vi++) {
                var vv2 = vox[vi];
                if (!vv2) continue;
                tx[vi * 4] = vv2 & 255; tx[vi * 4 + 1] = (vv2 >>> 8) & 255; tx[vi * 4 + 2] = (vv2 >>> 16) & 255; tx[vi * 4 + 3] = ((vv2 >>> 24) & 255) - 1;
            }
            out.tex = tx; out.dims = [w, d, n];
        }
        return out;
    }

    // ---------------------------------------------------------------- renderer
    function HiRenderer(retro) {
        this.retro = retro;
        var canvas = this.canvas = document.createElement('canvas');
        canvas.width = 4; canvas.height = 4;
        var gl = this.gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false });
        if (!gl) throw new Error('[stack-hi] no WebGL2');
        this.hdr = !!gl.getExtension('EXT_color_buffer_float');
        gl.getExtension('OES_texture_float_linear');
        this.pMesh = program(gl, VS_MESH, FS_MESH);
        this.pShadow = program(gl, VS_MESH, FS_SHADOW);
        this.pFloor = program(gl, VS_FLOOR, FS_FLOOR);
        this.pBright = program(gl, VS_POST, FS_BRIGHT);
        this.pBlur = program(gl, VS_POST, FS_BLUR);
        this.pCompose = program(gl, VS_POST, FS_COMPOSE);
        this.pFxaa = program(gl, VS_POST, FS_FXAA);
        this.quad = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        this.vaoQuad = gl.createVertexArray();
        gl.bindVertexArray(this.vaoQuad);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.bindVertexArray(null);
        this.gpu = new Map();            // atlas mesh -> { cuts: { lim: geometry } }
        this.smooth = false;
        this.nextGPU = null;             // only during a direct switch between High styles
        this.lastGood = new Map();       // item key -> geometry (a pose still being built shows the last one)
        this.queue = []; this.queued = new Set();
        this.items = [];
        this.frame = 0;
        this.fw = 0; this.fh = 0;
        this.floorTex = gl.createTexture(); this.floorVer = -1;
        this.decalTex = gl.createTexture(); this.decalVer = -1;
        this.shadowSize = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048);   // ~1 texel per world px of a big office; PCF softens it
        this.shadowTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, this.shadowSize, this.shadowSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
        this.shadowFbo = fboOf(gl, [], this.shadowTex);
        // the office straight from above (floor contact shade): plain depth, no compare
        this.topSize = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048);
        this.topTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.topTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, this.topSize, this.topSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        this.topFbo = fboOf(gl, [], this.topTex);
        this.topSig = '';
        this.max3d = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) || 256;
        this.emptyTex3 = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_3D, this.emptyTex3);
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        this.stats = { draws: 0, built: 0, tris: 0, pending: 0, ms: 0 };
    }
    S.HiRenderer = HiRenderer;
    var H = HiRenderer.prototype;

    H._ensureTargets = function (w, h) {
        var gl = this.gl;
        if (this.fw === w && this.fh === h && this.fbo) return;
        var del = function (list) { list.forEach(function (t) { if (t) gl.deleteTexture(t); }); };
        if (this.fbo) {
            del([this.tCol, this.tId, this.tDepth, this.tLdr, this.tB1, this.tB2]);
            [this.fbo, this.fboLdr, this.fboB1, this.fboB2].forEach(function (f) { gl.deleteFramebuffer(f); });
        }
        this.fw = w; this.fh = h;
        this.canvas.width = w; this.canvas.height = h;
        var hdr = this.hdr;
        this.tCol = tex2d(gl, w, h, hdr ? gl.RGBA16F : gl.RGBA8, gl.RGBA, hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, gl.LINEAR);
        this.tId = tex2d(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST);
        this.tDepth = tex2d(gl, w, h, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, gl.NEAREST);
        this.fbo = fboOf(gl, [this.tCol, this.tId], this.tDepth);
        this.tLdr = tex2d(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
        this.fboLdr = fboOf(gl, [this.tLdr], null);
        var bw = Math.max(1, Math.ceil(w / 4)), bh = Math.max(1, Math.ceil(h / 4));
        this.bw = bw; this.bh = bh;
        this.tB1 = tex2d(gl, bw, bh, hdr ? gl.RGBA16F : gl.RGBA8, gl.RGBA, hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, gl.LINEAR);
        this.tB2 = tex2d(gl, bw, bh, hdr ? gl.RGBA16F : gl.RGBA8, gl.RGBA, hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, gl.LINEAR);
        this.fboB1 = fboOf(gl, [this.tB1], null);
        this.fboB2 = fboOf(gl, [this.tB2], null);
    };

    // GPU geometry of an atlas mesh cut to `lim` slices (built now, or queued
    // when big: a big piece costs a few ms, people are built at once).
    H._geom = function (m, lim) {
        var e = this.gpu.get(m);
        if (!e) { e = { cuts: {} }; this.gpu.set(m, e); }
        e.used = this.frame;
        var g = e.cuts[lim];
        if (g) return g.empty ? null : g;
        var size = m.w * m.d * lim;
        if (this._budget > 0 || (size <= 60000 && this._budget > -3)) return this._build(m, lim, e, this.smooth);
        var qk = m;
        if (!this.queued.has(qk)) { this.queued.add(qk); this.queue.push([m, lim]); }
        return null;
    };
    H._build = function (m, lim, e, smooth) {
        var t0 = performance.now(), gl = this.gl;
        var data = null;
        // Parametric High models share the scene, but have their own geometry and normals.
        if (smooth && S.highForm && (lim === m.n || String(m.owner).startsWith("wall|"))) {
            try { data = S.highForm(m,lim,this.max3d); } catch (err) { console.warn('[forms] build', m.owner, err); }
        }
        if (!data) {
            try { data = meshVoxels(this.retro.atlas, m, lim, false); } catch (err) { data = null; }
        }
        if (!data) { e.cuts[lim] = { empty: true }; return null; }
        // a busy surface (wood grain, leaves, brick) merges into few faces when its colours come from a 3D texture
        var tex3 = null, max3 = this.max3d;
        if (!data.norm && data.quads > 250 && m.w <= max3 && m.d <= max3 && lim <= max3) {
            var td = null;
            try { td = meshVoxels(this.retro.atlas, m, lim, true); } catch (err) { td = null; }
            if (td && td.quads < data.quads * 0.7) {
                data = td;
                tex3 = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_3D, tex3);
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
                gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, td.dims[0], td.dims[1], td.dims[2], 0, gl.RGBA, gl.UNSIGNED_BYTE, td.tex);
                gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
                td.tex = null;
            }
        }
        if (data.label) {
            var image = data.label;
            tex3 = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_3D, tex3);
            gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, image.width, image.height, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.generateMipmap(gl.TEXTURE_3D);
        }
        var vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        var vb = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vb);
        gl.bufferData(gl.ARRAY_BUFFER, data.pos, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, data.norm ? gl.FLOAT : gl.SHORT, false, 0, 0);
        var cb = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, cb);
        gl.bufferData(gl.ARRAY_BUFFER, data.col, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
        var nb = null;
        if (data.norm) {
            nb = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, nb);
            gl.bufferData(gl.ARRAY_BUFFER, data.norm, gl.STATIC_DRAW);
            gl.enableVertexAttribArray(2);
            gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
        }
        var ib = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.idx, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        var g = { vao: vao, bufs: nb ? [vb, cb, ib, nb] : [vb, cb, ib], curved: !!nb, count: data.idx.length, oz: m.oz, n: m.n, tex3: tex3, label:!!data.label, origin: [m.ox, m.oy, m.oz] };
        e.cuts[lim] = g;
        this.stats.built++;
        this._budget -= performance.now() - t0;
        return g;
    };
    H._free = function (e) {
        var gl = this.gl;
        Object.keys(e.cuts).forEach(function (k) {
            var g = e.cuts[k];
            if (g && g.vao) { gl.deleteVertexArray(g.vao); g.bufs.forEach(function (b) { gl.deleteBuffer(b); }); if (g.tex3) gl.deleteTexture(g.tex3); g.vao = null; }
        });
        e.cuts = {};
    };
    // Meshes the atlas dropped (layout rebuilt, a pose space recycled) and
    // poses not seen for a while go.
    H._sweep = function () {
        var self = this, f = this.frame;
        this.gpu.forEach(function (e, m) {
            if (!m.alive || f - (e.used || 0) > 900) { self._free(e); self.gpu.delete(m); }
        });
        this.lastGood.forEach(function (v, k) { if (f - v.f > 300) self.lastGood.delete(k); });
    };

    // Two pieces may have faces in one and the same plane: a sleeve and the shirt, two walls, a cabinet pushed against another.
    // The card would then pick the front one pixel by pixel, anew for every view, and the spot flickers. So every piece has a
    // step of its own toward the viewer, far below a pixel (a step is STEP / 1024 world px): the same one of two always wins.
    var STEP = 3, KIND = { slab: 0, wall: 1, f: 4, kitchen: 9, studio: 9, decor: 10, org: 11, chair: 12, pl: 14, ps: 15, pt: 16, pb: 17, pa: 17, phip: 18, ph: 19, pp: 20, pdi: 21, pm: 22 };
    H.stepOf = function (it, m) {
        var k = String(m.owner || '').split('|'), base = KIND[k[0]];
        if (base == null) base = 13;
        if (k[0] === 'wall') base += k[1] === 'post' ? 2 : k[1] === 'part' && k[2] === 'v' ? 1 : 0;
        else if (k[0] === 'f') base += (it.id || 0) % 5;      // (neighbours: by their place in the office)
        return base;
    };
    function sliceLimit(it, m) {
        return it.maxZ != null ? Math.max(0, Math.min(m.n, Math.floor(it.maxZ - m.oz))) : m.n;
    }
    // Keep showing the current office while the other geometry is built in
    // small batches. Only one canvas, shader set, shadow map and picking buffer.
    // The second mesh cache exists only until the swap or cancellation.
    H.cancelSwitch = function () {
        if (this.nextGPU) this.nextGPU.forEach(this._free, this);
        this.nextGPU = null;
        this.nextReady = false;
    };
    H.begin = function (smooth) {
        this.items.length = 0;
        this.frame++;
        this._budget = 10;
        this._idSeen = Object.create(null);
        if (this.smooth === smooth) {
            if (this.nextGPU) this.cancelSwitch();
        } else if (!this.gpu.size || this.nextReady) {
            this.gpu.forEach(this._free, this);
            this.gpu = this.nextGPU || new Map();
            this.nextGPU = null;
            this.nextReady = false;
            this.smooth = smooth;
            this.topMat = null; // redraw contact shadows using the new silhouettes
            this.queue.length = 0;
            this.queued.clear();
            this.lastGood.clear();
        } else if (!this.nextGPU) {
            this.nextGPU = new Map();
        }
    };
    // Used behind the loading screen and on a style change. Avoid filling
    // the active pose queue with upcoming models or showing mixed geometry.
    H.prepare = function (list) {
        var cache = this.nextGPU || this.gpu;
        var smooth = this.nextGPU ? !this.smooth : this.smooth;
        for (var i = 0; i < list.length; i++) {
            var it = list[i], m = it.mesh;
            if (!m || !m.alive) continue;
            var lim = sliceLimit(it, m), e = cache.get(m);
            if (!lim || (e && e.cuts[lim])) continue;
            if (this._budget <= 0) return false;
            if (!e) { e = { cuts: {} }; cache.set(m, e); }
            e.used = this.frame;
            this._build(m, lim, e, smooth);
        }
        if (this.nextGPU) this.nextReady = true;
        return true;
    };
    H.push = function (it) {
        var m = it.mesh;
        if (!m || !m.alive) return;
        var R = this.retro;
        R.atlas.touch(m, R.stamp);
        var n = m.n, lim = sliceLimit(it, m);
        if (lim <= 0) return;
        var g = this._geom(m, lim);
        // a person's part / a pose being built keeps its last look (nobody blinks out)
        var idn = it.id || 0, seen = this._idSeen[idn] = (this._idSeen[idn] || 0) + 1, lk = idn + '#' + seen;
        if (g) this.lastGood.set(lk, { g: g, f: this.frame, m: m });
        else {
            var lg = this.lastGood.get(lk);
            if (lg && lg.g.vao && lg.m.alive) g = lg.g;
        }
        if (!g) return;
        var sw = null;
        if (it.sway) {
            var ns = Math.min(48, n), arr = new Float32Array(96);
            for (var i = 0; i < ns; i++) {
                var k = ns > 1 ? Math.round(i / (ns - 1) * (n - 1)) : 0, v = it.sway(k, n) || [0, 0];
                arr[i * 2] = v[0] || 0; arr[i * 2 + 1] = v[1] || 0;
            }
            sw = { arr: arr, ns: ns, oz: m.oz, n: n };
        }
        this.items.push({ g: g, step: this.stepOf(it, m), x: it.x, y: it.y, z: (it.z || 0), turn: it.turn || 0, id: it.id || 0,
            alpha: it.alpha == null ? 1 : it.alpha, tint: it.tint || null, tintAmt: it.tintAmt || 0, desat: it.desat || 0,
            screen: it.screen || 0, shadow: it.shadow !== false, sway: sw });
    };

    H.setFloorFrom = function (retro) {
        var gl = this.gl;
        if (retro.floorSrc && retro.floorVer !== this.floorVer) {
            this.floorVer = retro.floorVer;
            gl.bindTexture(gl.TEXTURE_2D, this.floorTex);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, retro.floorSrc);
            gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        }
        if (retro.decalVer !== this.decalVer) {
            this.decalVer = retro.decalVer;
            this.hasDecals = !!retro.decalSrc;
            if (retro.decalSrc) {
                gl.bindTexture(gl.TEXTURE_2D, this.decalTex);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, retro.decalSrc);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            }
        }
        return !!retro.floorSrc;
    };

    // The sun's view: an orthographic box round the office, along the shadow direction.
    function lightMatrix(L, box) {
        var f = [-L[0], -L[1], -L[2]];
        var up = Math.abs(f[2]) > 0.95 ? [0, 1, 0] : [0, 0, 1];
        var r = cross(f, up); r = nrm(r);
        var u = nrm(cross(r, f));
        var mins = [Infinity, Infinity, Infinity], maxs = [-Infinity, -Infinity, -Infinity];
        for (var i = 0; i < 8; i++) {
            var p = [i & 1 ? box[3] : box[0], i & 2 ? box[4] : box[1], i & 4 ? box[5] : box[2]];
            var a = [dot(p, r), dot(p, u), dot(p, f)];
            for (var j = 0; j < 3; j++) { mins[j] = Math.min(mins[j], a[j]); maxs[j] = Math.max(maxs[j], a[j]); }
        }
        var sx = 2 / (maxs[0] - mins[0]), sy = 2 / (maxs[1] - mins[1]), sz = 2 / (maxs[2] - mins[2]);
        var tx = -(maxs[0] + mins[0]) / 2 * sx, ty = -(maxs[1] + mins[1]) / 2 * sy, tz = -(maxs[2] + mins[2]) / 2 * sz;
        // column-major
        return new Float32Array([
            r[0] * sx, u[0] * sy, f[0] * sz, 0,
            r[1] * sx, u[1] * sy, f[1] * sz, 0,
            r[2] * sx, u[2] * sy, f[2] * sz, 0,
            tx, ty, tz, 1
        ]);
    }
    // Straight down: x, y over the office box; depth 0 at the top of the box, 1 at its bottom.
    function topMatrix(box) {
        var sx = 2 / (box[3] - box[0]), sy = 2 / (box[4] - box[1]), sz = 2 / (box[5] - box[2]);
        return new Float32Array([
            sx, 0, 0, 0,
            0, sy, 0, 0,
            0, 0, -sz, 0,
            -(box[3] + box[0]) / 2 * sx, -(box[4] + box[1]) / 2 * sy, (box[5] + box[2]) / 2 * sz, 1
        ]);
    }
    function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
    function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
    function nrm(v) { var l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }

    // The look of the hour, from the shared light environment (stack-scene.js lightEnv).
    function hiEnv(env) {
        var night = env.night || 0, amb = env.ambient || [1, 1, 1];
        var sh = env.shadow || [0.55, -0.42];
        var L = nrm([-sh[0], -sh[1], 1.25]);                 // the sun casts the same shadows as 3D Retro
        var day = 1 - night;
        return {
            L: L,
            sunCol: [1.30 * (0.15 + 0.85 * day), 1.12 * (0.15 + 0.85 * day), 0.88 * (0.2 + 0.8 * day)],
            sky: [0.30 * (0.45 + 0.55 * day), 0.34 * (0.5 + 0.5 * day), 0.42 * (0.6 + 0.4 * day)],
            gnd: [0.21, 0.16, 0.12].map(function (v) { return v * (0.5 + 0.5 * day); }),
            fill: [0.15 + 0.08 * night, 0.11 + 0.05 * night, 0.07 + 0.02 * night],   // warm ceiling light, cosier at night
            ambient: [Math.min(1.1, amb[0] * 1.02 + 0.06 * night), Math.min(1.1, amb[1] + 0.04 * night), Math.min(1.1, amb[2])],
            night: night
        };
    }

    // cam: as stack-gl.js render(); env: stack-scene.js lightEnv; opts: { dof }
    H.render = function (cam, env, floorRect, box, opts) {
        var t0 = performance.now();
        var gl = this.gl, self = this;
        opts = opts || {};
        // the queue of big pieces: a few per frame
        while (this.queue.length && this._budget > 0) {
            var job = this.queue.shift(); this.queued.delete(job[0]);
            if (!job[0].alive) continue;
            var e = this.gpu.get(job[0]) || { cuts: {} };
            this.gpu.set(job[0], e);
            if (!e.cuts[job[1]]) this._build(job[0], job[1], e, this.smooth);
        }
        this.stats.pending = this.queue.length;
        if (this.frame % 120 === 0) this._sweep();
        this._ensureTargets(cam.fw, cam.fh);
        var hasFloor = this.setFloorFrom(this.retro);
        var E = hiEnv(env);
        var cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
        var camU = [cam.cx, cam.cy, cy, sy], projU = [cam.squash, cam.spacing, cam.scale, 0], viewU = [cam.fw, cam.fh, cam.ox, cam.oy];
        // toward the viewer (world): the direction that keeps the screen point
        var vv = nrm([cam.spacing * sy, cam.spacing * cy, cam.squash]);
        var lights = env.lights || [], nL = Math.min(16, lights.length), LP = new Float32Array(64), LC = new Float32Array(64);
        for (var i = 0; i < nL; i++) {
            var Lt = lights[i];
            LP.set([Lt.x, Lt.y, Lt.z, Lt.r * 1.35], i * 4);
            LC.set([Math.pow(Lt.c[0], 2.2), Math.pow(Lt.c[1], 2.2), Math.pow(Lt.c[2], 2.2), Lt.k * 2.6], i * 4);
        }
        var lightMat = lightMatrix(E.L, box);
        var items = this.items;

        // 1. shadow map
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
        gl.viewport(0, 0, this.shadowSize, this.shadowSize);
        gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
        gl.disable(gl.BLEND);
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2.0);
        var ps = this.pShadow;
        gl.useProgram(ps.p);
        gl.uniform1i(ps.u.u_shadowPass, 1);
        gl.uniformMatrix4fv(ps.u.u_lightMat, false, lightMat);
        gl.uniform4fv(ps.u.u_cam, camU); gl.uniform4fv(ps.u.u_proj, projU); gl.uniform4fv(ps.u.u_view, viewU);
        if (E.night < 0.97) {
            for (i = 0; i < items.length; i++) {
                var it = items[i];
                if (!it.shadow) continue;
                this._drawItem(ps, it, true);
            }
        }
        gl.disable(gl.POLYGON_OFFSET_FILL);
        // 1b. the office from straight above (floor contact shade), every few frames
        var topMat = this.topMat = this.topMat && this.frame % 4 !== 1 ? this.topMat : null;
        var zLo = box[2], zHi = box[5];
        if (!topMat) {
            topMat = this.topMat = topMatrix(box);
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.topFbo);
            gl.viewport(0, 0, this.topSize, this.topSize);
            gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
            gl.uniformMatrix4fv(ps.u.u_lightMat, false, topMat);
            for (i = 0; i < items.length; i++) { if (items[i].shadow && items[i].alpha > 0.5) this._drawItem(ps, items[i], true); }
        }

        // 2. the scene: floor, then every item, depth tested (HDR colour + ids)
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.viewport(0, 0, cam.fw, cam.fh);
        gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
        gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
        gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
        var setLighting = function (pr) {
            gl.uniform4fv(pr.u.u_cam, camU); gl.uniform4fv(pr.u.u_proj, projU); gl.uniform4fv(pr.u.u_view, viewU);
            gl.uniformMatrix4fv(pr.u.u_lightMat, false, lightMat);
            gl.uniform2f(pr.u.u_shadowTexel, 1 / self.shadowSize, 1 / self.shadowSize);
            gl.uniform3fv(pr.u.u_sunL, E.L); gl.uniform3fv(pr.u.u_sunCol, E.sunCol);
            gl.uniform3fv(pr.u.u_skyCol, E.sky); gl.uniform3fv(pr.u.u_gndCol, E.gnd); gl.uniform3fv(pr.u.u_fill, E.fill);
            gl.uniform3fv(pr.u.u_viewV, vv);
            gl.uniform1i(pr.u.u_nLights, nL); gl.uniform4fv(pr.u.u_lights, LP); gl.uniform4fv(pr.u.u_lightCol, LC);
            gl.uniform3fv(pr.u.u_ambient, E.ambient);
            gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, self.shadowTex); gl.uniform1i(pr.u.u_shadow, 3);
        };
        if (hasFloor && floorRect) {
            var pf = this.pFloor;
            gl.useProgram(pf.p);
            setLighting(pf);
            gl.uniform4f(pf.u.u_rect, floorRect.x, floorRect.y, floorRect.w, floorRect.h);
            gl.uniform4f(pf.u.u_texRect, floorRect.tx || 0, floorRect.ty || 0, floorRect.tw == null ? 1 : floorRect.tw, floorRect.th == null ? 1 : floorRect.th);
            gl.uniform1f(pf.u.u_mul, (env.floorMul || 1) * 0.82);
            gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.floorTex); gl.uniform1i(pf.u.u_tex, 0);
            gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.decalTex); gl.uniform1i(pf.u.u_decal, 1);
            gl.uniform1f(pf.u.u_hasDecal, this.hasDecals ? 1 : 0);
            gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.topTex); gl.uniform1i(pf.u.u_height, 2);
            gl.uniformMatrix4fv(pf.u.u_topMat, false, topMat);
            gl.uniform2f(pf.u.u_topZ, zHi, zHi - zLo);
            gl.bindVertexArray(this.vaoQuad);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
        var pm = this.pMesh;
        gl.useProgram(pm.p);
        setLighting(pm);
        gl.uniform1i(pm.u.u_shadowPass, 0);
        gl.uniform1f(pm.u.u_time, env.time); gl.uniform1f(pm.u.u_night, E.night);
        gl.uniform4fv(pm.u.u_sky0, env.sky0); gl.uniform4fv(pm.u.u_sky1, env.sky1);
        var tris = 0;
        gl.enable(gl.POLYGON_OFFSET_FILL);
        for (i = 0; i < items.length; i++) { gl.polygonOffset(0, -STEP * items[i].step); this._drawItem(pm, items[i], false); tris += items[i].g.count / 3; }
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.bindVertexArray(null);
        gl.disable(gl.DEPTH_TEST);
        this.stats.draws = items.length; this.stats.tris = tris | 0;

        // 3. bloom (quarter size)
        var post = function (pr, fbo, w, h) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.viewport(0, 0, w, h);
            gl.useProgram(pr.p);
        };
        gl.bindVertexArray(this.vaoQuad);
        post(this.pBright, this.fboB1, this.bw, this.bh);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tCol); gl.uniform1i(this.pBright.u.u_src, 0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tId); gl.uniform1i(this.pBright.u.u_id, 1);
        gl.uniform2f(this.pBright.u.u_px, 1 / cam.fw, 1 / cam.fh);
        gl.uniform1f(this.pBright.u.u_thresh, this.hdr ? 0.85 : 0.7);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        for (var pass = 0; pass < 2; pass++) {
            post(this.pBlur, this.fboB2, this.bw, this.bh);
            gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tB1); gl.uniform1i(this.pBlur.u.u_src, 0);
            gl.uniform2f(this.pBlur.u.u_dir, (1 + pass) / this.bw, 0);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            post(this.pBlur, this.fboB1, this.bw, this.bh);
            gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tB2); gl.uniform1i(this.pBlur.u.u_src, 0);
            gl.uniform2f(this.pBlur.u.u_dir, 0, (1 + pass) / this.bh);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }

        // 4. compose: depth of field, bloom, tone map, grade
        var pc = this.pCompose;
        post(pc, this.fboLdr, cam.fw, cam.fh);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tCol); gl.uniform1i(pc.u.u_col, 0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tDepth); gl.uniform1i(pc.u.u_depth, 1);
        gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tB1); gl.uniform1i(pc.u.u_bloom, 2);
        gl.uniform2f(pc.u.u_px, 1 / cam.fw, 1 / cam.fh);
        var dof = opts.dof || null;
        if (dof) gl.uniform4f(pc.u.u_dof, dof.focus, dof.range, dof.perDepth, dof.max);
        else gl.uniform4f(pc.u.u_dof, 0, 0, 0, 0);
        gl.uniform1f(pc.u.u_bloomK, 0.55 + 0.6 * E.night);
        gl.uniform1f(pc.u.u_exposure, 1.05);
        gl.uniform1f(pc.u.u_vignette, 0.22);
        gl.uniform3f(pc.u.u_grade, 0.96, 0.93, 1.0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // 5. FXAA to the canvas
        var pa = this.pFxaa;
        post(pa, null, cam.fw, cam.fh);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tLdr); gl.uniform1i(pa.u.u_src, 0);
        gl.uniform2f(pa.u.u_px, 1 / cam.fw, 1 / cam.fh);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindVertexArray(null);
        this.stats.ms = performance.now() - t0;
        return this.canvas;
    };
    H._drawItem = function (pr, it, shadowPass) {
        var gl = this.gl, u = pr.u;
        gl.uniform4f(u.u_item, it.x, it.y, it.z, it.turn);
        if (it.sway) {
            gl.uniform4f(u.u_swayInfo, it.sway.oz, it.sway.n, it.sway.ns, 1);
            gl.uniform2fv(u.u_sway, it.sway.arr);
        } else gl.uniform4f(u.u_swayInfo, 0, 1, 1, 0);
        if (shadowPass) gl.uniform4f(u.u_obj, it.id, it.alpha, 0, 0);
        else {
            gl.uniform4f(u.u_obj, it.id, it.alpha, it.tint ? Math.min(0.999, it.tintAmt) : 0, Math.min(1, it.desat * 1));
            if (it.tint) gl.uniform3f(u.u_tint, it.tint[0] / 255, it.tint[1] / 255, it.tint[2] / 255);
            gl.uniform1f(u.u_screen, it.screen || 0);
            var g3 = it.g;
            gl.activeTexture(gl.TEXTURE4);
            gl.bindTexture(gl.TEXTURE_3D, g3.tex3 || this.emptyTex3);
            gl.uniform1i(u.u_vox, 4);
            gl.uniform4f(u.u_voxOrigin, g3.origin[0], g3.origin[1], g3.origin[2], g3.tex3 && !g3.label ? 1 : 0);
        }
        gl.bindVertexArray(it.g.vao);
        gl.drawElements(gl.TRIANGLES, it.g.count, gl.UNSIGNED_INT, 0);
    };

    // Object id under an fbo pixel (0 = none), as stack-gl.js pick().
    H.pick = function (fx, fy) {
        var gl = this.gl;
        if (!this.fbo || fx < 0 || fy < 0 || fx >= this.fw || fy >= this.fh) return 0;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.readBuffer(gl.COLOR_ATTACHMENT1);
        var px = new Uint8Array(4);
        gl.readPixels(fx | 0, (this.fh - 1 - fy) | 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (px[3] < 128) return 0;
        return px[0] + px[1] * 256 + px[2] * 65536;
    };

    S._meshVoxels = meshVoxels;   // (tests)
})();
