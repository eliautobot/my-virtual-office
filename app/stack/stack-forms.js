// 3D High — continuous surfaces in the shared, Z-up office coordinate system.
// One indexed mesh per cached scene part, not one draw call per primitive.
// The atlas is only the lifetime/identity handle; no slice data are read here.
(function(S){
'use strict';
const C=S.color, tone=C.tone, PI=Math.PI, TAU=2*PI;
const STEEL='#647383', INK='#26303b', BRASS='#dba564', BEIGE='#ddd1b6', OAK='#c38b60', DARK='#744436', CREAM='#f1e5d4';
const LIGHT=1, DISPLAY=2, GLASS=3, METAL=4, SOFT=5, WOOD=6, GLAZE=7;
const cross=(a,b)=>[a[1]*b[2]-b[1]*a[2],a[2]*b[0]-b[2]*a[0],a[0]*b[1]-b[0]*a[1]];
function unit(a){let l=Math.hypot(...a)||1;return a.map(v=>v/l)}
class Shape {
    constructor(){this.p=[];this.n=[];this.c=[];this.i=[]}
    vertex(x,y,z,nx,ny,nz){
        this.p.push(x,y,z,this.m*8);
        this.n.push(nx,ny,nz);
        this.c.push(this.rgb[0],this.rgb[1],this.rgb[2],255);
    }
    surface(color,mat){this.rgb=C.rgb(color);this.m=mat||0}
    // Join adjacent contours. Tessellation only follows the curved sections.
    join(n,rows){
        let a=this.p.length/4-(rows+1)*n;
        for(let k=0;k<rows;k++,a+=n) for(let j=0;j<n;j++){
            let s=a+j,t=a+(j+1)%n;
            this.i.push(s,t,s+n,t,t+n,s+n);
        }
    }
    cap(n,start){
        let a=this.p.length/4-n;
        for(let j=1;j<n-1;j++) this.i.push(a,start?a+j+1:a+j,start?a+j:a+j+1);
    }
    box(x,y,z,w,d,h,color,r=0.55,mat=0){
        if(w<=0||d<=0||h<=0)return;
        this.surface(color,mat);
        // Flat tiny details: six quads. The outline of a keyboard key
        // or a thin stripe is already narrower than a display pixel.
        if(Math.max(w,d,h)<3 || Math.min(w,d,h)<.47 || !r){
            for(let a=0;a<3;a++)for(let side=0;side<2;side++){
                const base=this.p.length/4;
                for(let j=0;j<4;j++){
                    const i=(side<<a)|((j===1||j===2?1:0)<<((a+1)%3))|((j>=2?1:0)<<((a+2)%3));
                    const u=side?1:-1;
                    this.vertex(x+(i&1?w:0),y+(i&2?d:0),z+(i&4?h:0),a===0?u:0,a===1?u:0,a===2?u:0);
                }
                if(side)this.i.push(base,base+1,base+2,base,base+2,base+3);
                else this.i.push(base,base+2,base+1,base,base+3,base+2);
            }
            return;
        }
        r=Math.min(r,w*.499,d*.499);
        const b=Math.min(r*.96,h*.49),steps=r>2?4:r>.8?2:1,n=(steps+1)*4;
        const ring=(z0,dr,t,nz)=>{
            for(let q=0;q<4;q++){
                let cx=x+(q===0||q===3?w-r:r),cy=y+(q<2?d-r:r);
                for(let j=0;j<=steps;j++){
                    const angle=(q+j/steps)*PI/2,u=Math.cos(angle),v=Math.sin(angle);
                    this.vertex(cx+u*dr,cy+v*dr,z0,t*u,t*v,nz);
                }
            }
        };
        ring(z,r-b,0,-1);this.cap(n,true);
        ring(z+b,r,1,0);ring(z+h-b,r,1,0);
        ring(z+h,r-b,0,1);this.cap(n,false);this.join(n,3);
    }
    ball(x,y,z,a,b,c,color,mat=SOFT,n=12,tilt=0,axis=0){
        this.surface(color,mat);
        const rows=Math.max(4,n/2|0),ct=Math.cos(tilt),st=Math.sin(tilt),ca=Math.cos(axis),sa=Math.sin(axis);
        for(let k=0;k<=rows;k++){
            let v=PI*(k/rows-.5),sv=Math.sin(v),cv=Math.cos(v);
            for(let j=0;j<n;j++){
                let u=j*TAU/n,dx=cv*Math.cos(u),dy=cv*Math.sin(u);
                let px=a*dx*ct+c*sv*st,py=b*dy;
                let nx=dx/a*ct+sv/c*st,ny=dy/b,nz=sv/c*ct-dx/a*st,l=1/Math.hypot(nx,ny,nz);
                this.vertex(x+px*ca-py*sa,y+px*sa+py*ca,z+c*sv*ct-a*dx*st,(nx*ca-ny*sa)*l,(nx*sa+ny*ca)*l,nz*l);
            }
        }
        this.join(n,rows);
    }
    rod(a,b,r,color,mat=0,end=r,n=10){
        const dir=b.map((v,i)=>v-a[i]),len=Math.hypot(...dir);
        if(len<1e-4)return;
        const w=unit(dir),u=unit(cross(w,Math.abs(w[2])>.92?[0,1,0]:[0,0,1])),v=cross(w,u),slope=(r-end)/len;
        this.surface(color,mat);
        for(let k=0;k<4;k++){
            let p=k<2?a:b,R=k<2?r:end;
            for(let j=0;j<n;j++){
                let t=TAU*j/n,ct=Math.cos(t),st=Math.sin(t);
                let X=u[0]*ct+v[0]*st,Y=u[1]*ct+v[1]*st,Z=u[2]*ct+v[2]*st;
                let f=k===1||k===2?1:0,h=f?slope:k===0?-1:1;
                this.vertex(p[0]+R*X,p[1]+R*Y,p[2]+R*Z,f*X+w[0]*h,f*Y+w[1]*h,f*Z+w[2]*h);
            }
            if(k===0||k===3)this.cap(n,!k);
            if(k===2)this.join(n,1);
        }
    }
    post(x,y,z,h,r,c,mat=0,r2=r,n=16){this.rod([x,y,z],[x,y,z+h],r,c,mat,r2,n)}
    finish(){
        if(!this.i.length)return null;
        return {label:this.label,pos:new Float32Array(this.p),col:new Uint8Array(this.c),norm:new Float32Array(this.n),idx:new Uint32Array(this.i)};
    }
}
function plant(g,x,y,z,s,tall){
    let h=tall?14:9,pot=tall?'#bf7254':'#f7f0df',n=tall?24:13;
    g.post(x,y,z,s*h,5.4*s,pot,GLAZE,7*s,20);
    g.post(x,y,z+s*(h-1.6),s*1.6,s*7.5,pot,GLAZE,7.5*s,20);
    g.post(x,y,z+h*s,.22*s,6.25*s,'#553929');
    let root=z+h*s;
    if(tall)g.post(x,y,root,41*s,.85*s,'#546039',0,.35*s);
    for(let i=0;i<n;i++){
        let a=i*2.4,u=i/n,t=1-u,cs=Math.cos(a),sn=Math.sin(a);
        let dist=s*(tall?10:7)*(0.38+.62*t),Z=root+s*(tall?7+u*36:2+u*6);
        let l=s*(tall?10:6),tilt=.12+t*1.32;
        let cx=x+cs*dist,cy=y+sn*dist,cz=Z+l*.62;
        g.rod([x,y,Z-s*(tall?7:2)],[cx,cy,cz],.38*s,'#457446',SOFT,.18*s,5);
        g.ball(cx,cy,cz,s*.95,s*(tall?4:2.4),l,['#398366','#678f48','#88ae52','#306748'][i%4],SOFT,8,tilt,a);
    }
}
function mug(g,x,y,z,c,side=1){
    g.post(x,y,z,5.7,2.5,c,GLAZE,3);
    g.post(x,y,z+5.71,.09,2.56,'#412921');
    for(let j=0;j<7;j++){
        let p=i=>[x+side*(2.45+2.1*Math.sin(i*PI/7)),y,z+3+1.8*Math.cos(i*PI/7)];
        g.rod(p(j),p(j+1),.43,c,GLAZE,.43,6);
    }
}
// A screen: its casing stands on z, the glass looks to +y.
function screen(g,x,y,z,w,h,accent){
    g.box(x-w/2,y-1.55,z,w,3,h,INK,1.3,GLAZE);
    g.box(x-w/2+1.1,y+1.42,z+1.65,w-2.2,.23,h-2.75,'#283855',.09,DISPLAY);
    g.box(x-2,y+1.47,z+.7,4,.11,.29,accent,.04,METAL);
    g.box(x-w*.32,y-2.45,z+3,w*.64,1.2,h-7,'#343f49',.5);
    for(let v=z+5.2;v<z+h-6.5;v+=2.6)g.box(x-w*.23,y-2.65,v,w*.46,.5,.7,INK,.1);
    g.box(x-w*.2,y-1.85,z+1.6,w*.4,.6,.5,accent,.1);
}
// Its foot on a top at z0 with the neck behind the casing, or a pole clamped to the top with a plate on the casing (at: where
// the pole stands, y).
function stand(g,x,y,z0,z,w,h,c=STEEL){
    g.box(x-w*.21,y-4.4,z0-.2,w*.42,8.4,1.1,c,1.7,METAL);
    g.box(x-1.75,y-4.1,z0+.4,3.5,1.8,z+h*.52-z0,c,.75,METAL);
}
function plate(g,x,y,z,h,c,at){
    const m=z+h*.5;
    g.box(x-2.8,y-3.1,m-2.8,5.6,1,5.6,c,.5,METAL);
    g.rod([x,y-2.6,m],[x,at,m],1.1,c,METAL);
}
function pole(g,x,y,z0,z,h,c,at){
    plate(g,x,y,z,h,c,at);
    g.post(x,at,z0-.2,z+h*.5+2.2-z0,1.35,c,METAL);
    g.box(x-3.2,at-2,z0-.3,6.4,4.4,1.5,c,.8,METAL);
}
function monitor(g,x,y,z,w,h,accent){stand(g,x,y,z,z+3,w,h);screen(g,x,y,z+3,w,h,accent)}
function desk(g,f,boss){
    let p=f.colors||{},top=p.top||'#be8e71',body=p.body||DARK,leg=p.leg||INK,accent=p.accent||BRASS;
    let w=boss?96:64,d=boss?40:32,y=boss?-6:-18,l=-w/2,z=21;
    g.box(l,y,z-3,w,d,3,top,2.1,WOOD);
    g.box(l+1,y+1,z-4,w-2,d-2,1.2,body,.5,WOOD);
    for(let side of [-1,1]){
        let x=side*(w/2-4);
        if(boss||side===1){
            let b=boss?22:16,a=x+(side===1?2-b:-2);
            g.box(a,y+2,1,b,d-4,16.4,body,1.1,WOOD);
            g.box(a+1,y+3,0,b-2,d-6,1.2,leg,.6);
            for(let k=0;k<2;k++){
                g.box(a+.5,y+d-2.5,1.45+8*k,b-1,1.55,7.5,p.face||body,.7,WOOD);
                g.box(a+b/2-3.5,y+d-1,6+8*k,7,1,.85,accent,.3,METAL);
            }
        }else{
            for(let r of [y+4,y+d-4])g.rod([x-1,r,0],[x+1,r,17.4],1.35,leg,METAL,2);
            g.box(x-1.8,y+3,.4,2,d-6,1.6,leg,.6);
        }
    }
    g.box(l+3,y+2,boss?2:9,w-6,2,boss?16:8,body,.85,WOOD);
    if(boss){monitor(g,-21,-1,z,38,23,accent);monitor(g,21,-1,z,38,23,accent);plant(g,39,17,z,.52,false);mug(g,-36,20,z,CREAM)}
    else monitor(g,0,-10,z,41,24,accent);
    let ky=boss?22:1;
    g.box(-17,ky-2,z-.2,43,12,.56,'#33414a',1.8,SOFT);
    g.box(-15,ky,z+.36,30,8,.88,'#151e28',1);
    for(let i=0;i<4;i++)for(let j=0;j<12;j++){
        if(i===3&&j>2&&j<9)continue;
        g.box(-14.3+j*2.4,ky+.35+i*1.86,z+1.25,i===3&&j===2?16.5:2.14,1.58,.42,i===0&&j===0?accent:i===3?'#525e6d':'#45505e',.15);
    }
    g.ball(20,ky+4,z+.84,2.6,4,1.8,'#8696a0',GLAZE);
    g.box(19.6,ky+1.7,z+2.3,.7,1.6,.45,INK,.22);
}
function chair(g,t){
    let boss=t==='chair:boss',w=boss?13:t==='chair:meeting'?9:11,h=boss?23:15;
    let c=boss?'#774536':'#485461',shell=boss?'#492d2a':INK;
    for(let i=0;i<5;i++){
        let x=Math.cos(TAU*i/5)*w,y=Math.sin(TAU*i/5)*w;
        g.rod([0,0,4],[x,y,2.6],1.45,shell,METAL,.85,7);
        g.ball(x,y,1.42,1.55,1.55,1.42,INK,0,8);
    }
    g.post(0,0,3,6,2.1,shell);g.post(0,0,8,3,1.45,'#c1c6c8',METAL);
    g.box(-w,-9,9.5,w*2,18,3,shell,3);
    g.box(-w,-9,10.75,w*2,19,3.35,c,3,SOFT);
    g.rod([0,-3,9.5],[0,-12,12],1.4,shell);
    g.rod([0,-12,12],[0,-13,22],1.5,shell);
    g.box(-w,-13,14,w*2,3.3,h,shell,1.6);
    g.box(-w+.55,-11.5,14.8,w*2-1.1,4,h-1,c,1.95,SOFT);
    for(let k=0;k<3;k++)g.box(-w+2,-13.15,18+k*3,2*w-4,.28,.62,'#131d25',.12);
    if(boss)g.box(-10,-12,32,20,6,7,c,3,SOFT);
    for(let side of [-1,1]){
        let x=side*(w+1);
        g.post(x,0,10,8,1.1,STEEL,METAL);
        g.box(x-1.6,-6,17.5,3.2,12,1.7,shell,1.5);
    }
}
// Small stylised people. Their pose, expression, wardrobe and animation clocks
// come from the same rig as Retro. Move the chin up, not the crown: this
// keeps the standing height and name tag clearance while giving the shirt
// and arms more room. The shoulder slope is independent of the body length.
const HEAD_SCALE=.82, CROWN_Z=47.5, RISE=(1-HEAD_SCALE)*(CROWN_Z-24);
function fitHead(g){
    // Uniform scale once per cached head, including hair, glasses and hats.
    // Normals and the material channel do not change.
    const p=g.p;
    for(let i=0;i<p.length;i+=4){
        p[i]*=HEAD_SCALE;
        p[i+1]*=HEAD_SCALE;
        p[i+2]=CROWN_Z+(p[i+2]-CROWN_Z)*HEAD_SCALE;
    }
}
// Z-up head loft. Contours run from the flat of the chin to the crown.
// [height, half width, front, side, back, bridge relief]. The temple
// recesses above the cheekbone; the jaw breaks forward rather than
// growing as a sphere around the neck.
const PROFILE=[
    [23.65, 2.62, 7.59, 6.84, 5.1],
    [24.10, 4.12, 8.57, 5.54, 1.9],
    [25.25, 6.42, 9.32, 3.05,-1.9],
    [26.95, 8.78, 9.47, 1.39,-5.6],
    [28.25, 9.41, 9.81,  .79,-7.35],
    [29.72, 9.84,10.21,  .35,-8.70],
    [30.86,10.26,10.31,  .27,-9.39, .08],
    [31.42,10.50,10.35,  .18,-9.65,1.14],
    [32.13,10.55,10.37,  .12,-9.87,1.42],
    [33.82,10.47,10.18,  .06,-10.12,.58],
    [35.92,10.54,10.48,  .04,-10.31,.15],
    [37.37,10.6, 10.52, -.04,-10.19],
    [39.21,10.47,10.04, -.19,-9.79],
    [41.38, 9.57, 8.88, -.43,-9.04],
    [43.23, 7.49, 6.59, -.52,-7.2],
    [44.67, 4.67, 3.98, -.57,-4.9],
    [45.28, 1.92, 1.28, -.62,-2.31]
];
// Width and setback along a half-contour, from nose to ear to occiput.
// The forehead and cheeks are broad planes, with softer curves at the back.
const CONTOUR=[[0,0],[.117,.006],[.258,.018],[.413,.048],[.604,.123],[.778,.258],[.929,.515],[1,1],
    [.945,.355],[.781,.664],[.55,.871],[.288,.97],[0,1]];
const SIDE=CONTOUR.length-1, NFACE=SIDE*2;
const FACE=PROFILE.map(([z,w,front,side,back,nose=0])=>
    Array.from({length:NFACE},(_,j)=>{
        const q=Math.min(j,NFACE-j),[x,t]=CONTOUR[q];
        return [(j>SIDE?1:-1)*w*x,q<=7?front+(side-front)*t+(q===0?nose:0):side+(back-side)*t,z];
    }));
// Precompute smooth normals once, balancing segments of different lengths.
// Tint the vertices themselves, rather than attaching little balls to the cheeks.
function direction(a,b){return unit([b[0]-a[0],b[1]-a[1],b[2]-a[2]])}
function tangent(a,b,c){let u=direction(a,b),v=direction(b,c);return u.map((x,i)=>x+v[i])}
const FACE_TEMPLATE=FACE.map((ring,i)=>ring.map((p,j)=>{
    const u=tangent(ring[(j+NFACE-1)%NFACE],p,ring[(j+1)%NFACE]);
    const v=tangent((FACE[i-1]||ring)[j],p,(FACE[i+1]||ring)[j]);
    const n=i===0?[0,0,-1]:i===FACE.length-1?[0,0,1]:unit(cross(u,v));
    const blush=p[1]>6?Math.max(0,1-((Math.abs(p[0])-6.35)/3.4)**2-((p[2]-31.55)/1.8)**2):0;
    return {p,n,blush};
}));
// Fit accessories, eyelids and mouth strokes to the same surface, including
// when the expression changes. Points are in the head's own coordinate frame.
function faceY(x,z){
    let r=1;
    while(r<PROFILE.length-1&&PROFILE[r][0]<z)r++;
    const lo=FACE[r-1],hi=FACE[r],k=Math.max(0,Math.min(1,(z-lo[0][2])/(hi[0][2]-lo[0][2])));
    const u=Math.min(1,Math.abs(x)/((1-k)*PROFILE[r-1][1]+k*PROFILE[r][1]));
    let q=1;
    while(q<7&&CONTOUR[q][0]<u)q++;
    let t=(u-CONTOUR[q-1][0])/(CONTOUR[q][0]-CONTOUR[q-1][0]);
    return (lo[q-1][1]*(1-t)+lo[q][1]*t)*(1-k)+(hi[q-1][1]*(1-t)+hi[q][1]*t)*k;
}
// Split only triangles that straddle the beard line. Both sides share the
// same boundary, so the beard follows the jaw in profile without gaps.
function beardSurface(g,start,skin,hair,style){
    const goatee=style==='goatee',fuzz=style==='stubble',stride=NFACE;
    const beard=fuzz?C.mix(skin,hair,.52):tone(hair,.92);
    const mask=FACE_TEMPLATE.flatMap(ring=>ring.map(({p:[x,y,z]},j)=>{
        const u=Math.min(j,stride-j);
        return goatee?Math.min(27.91-z,3.94-Math.abs(x),y-4.3)
            :Math.min(27.65+Math.pow(u/6,3)*3.71-z,(6.98-u)*6,y+1.2);
    }));
    const base=g.p.length/4-mask.length,tri=g.i.splice(start);
    function point(a,b,inside){
        const k=a-base,l=b-base,t=k===l?0:mask[k]/(mask[k]-mask[l]);
        const blend=(arr,step,i)=>arr[step*a+i]*(1-t)+arr[step*b+i]*t;
        const v=g.p.length/4;
        g.surface(inside?beard:skin,SOFT);
        g.vertex(blend(g.p,4,0),blend(g.p,4,1),blend(g.p,4,2),
            ...unit([blend(g.n,3,0),blend(g.n,3,1),blend(g.n,3,2)]));
        return v;
    }
    for(let i=0;i<tri.length;i+=3){
        const indices=tri.slice(i,i+3),count=indices.filter(j=>mask[j-base]>0).length;
        if(!count||count===3){g.i.push(...indices);continue}
        for(const inside of [false,true]){
            const face=[];
            for(let k=0;k<3;k++){
                const a=indices[k],b=indices[(k+1)%3],inA=mask[a-base]>0;
                if(inA===inside)face.push(a);
                if(inA!==(mask[b-base]>0))face.push(point(a,b,inside));
            }
            for(let k=2;k<face.length;k++)g.i.push(face[0],face[k-1],face[k]);
        }
    }
    const rgb=C.rgb(beard);
    mask.forEach((v,j)=>{
        if(v<=0)return;
        const i=(base+j)*4;
        for(let k=0;k<3;k++)g.c[i+k]=rgb[k];
    });
}
function sculpt(g,skin,smiling,style,hair){
    const rgb=C.rgb(skin),start=g.i.length;
    g.surface(skin,SOFT);
    for(let i=0;i<FACE_TEMPLATE.length;i++){
        for(const {p,n,blush} of FACE_TEMPLATE[i]){
            g.rgb=blush?C.mix(rgb,'#e76e55',blush*(smiling?.32:.2)):rgb;
            g.vertex(...p,...n);
        }
        if(i===0||i===FACE.length-1)g.cap(NFACE,i===0);
    }
    g.join(NFACE,FACE.length-1);
    if(style==='goatee'||style==='beard'||style==='stubble')beardSurface(g,start,skin,hair,style);
}
// A tapered swept lock along the hairline, not a sphere over the brow.
function forelock(g,start,peak,end,depth,width,c){
    g.surface(c,SOFT);
    const steps=8,sides=10;
    for(let j=0;j<=steps;j++){
        const t=j/steps,u=1-t,r=Math.sqrt(.003+4*t*u)*(.72+.48*t);
        const center=start.map((x,i)=>u*u*x+2*u*t*peak[i]+t*t*end[i]);
        const dir=unit(peak.map((x,i)=>u*(x-start[i])+t*(end[i]-x)));
        const a=unit(cross(dir,[0,1,0])),b=cross(dir,a);
        for(let i=0;i<sides;i++){
            const angle=i*TAU/sides,ct=Math.cos(angle),st=Math.sin(angle);
            const p=center.map((x,k)=>x+r*(width*ct*a[k]+depth*st*b[k]));
            const n=unit(a.map((x,k)=>ct*x/width+st*b[k]/depth+dir[k]*(2*t-1)*.115/r));
            g.vertex(...p,...n);
        }
        if(!j||j===steps)g.cap(sides,!j);
    }
    g.join(sides,steps);
}
// Headwear, by the ids of HEADWEAR_STYLES (game.js). In head space, before fitHead: the face looks along +y, the
// ears are at x +-10.6, the hair ends between z 45 (bald) and 51 (an afro).
const COVERING=new Set(['hardhat','cap','beanie','santa','witch','sunhat']);
const GOLD='#ffca28', FUR='#f5f5f5', JEWEL='#e53935';
// The top of the hair in its middle: small headwear rests on it.
function hairTop(style){
    return style==='bald'?45.3:/buzz|fade/.test(style)?46.2:style==='afro'?50.6:style==='curly'||style==='mohawk'?48.6:47.4;
}
function chain(g,points,r,color,mat=SOFT){
    for(let i=1;i<points.length;i++)g.rod(points[i-1],points[i],r,color,mat,r,8);
}
function along(n,f){return Array.from({length:n+1},(_,i)=>f(i/n))}
function headwear(g,hat,c,style){
    const dark=tone(c,.78),light=C.mix(C.rgb(c),'#ffffff',.2),rest=hairTop(style);
    if(hat==='hardhat'){
        g.ball(0,0,42,13.6,13.25,8.4,c,GLAZE,20);
        g.post(0,0,40.7,1.1,14.9,c,GLAZE,14.9,24);
        g.ball(0,8.4,41.2,10.4,9.4,.9,c,GLAZE,18);
        for(const x of [-4.4,0,4.4])chain(g,along(10,t=>[x,12.9*Math.cos(t*PI)*(x?.93:1),42.3+(x?7.9:8.6)*Math.sin(t*PI)]),.72,light,GLAZE);
        g.box(-3,12.1,43.2,6,1.5,3.2,'#ffffff',.5);
    }else if(hat==='cap'){
        g.ball(0,0,42,13.6,13.25,7.68,c,SOFT,20);
        g.ball(0,10,41.1,11,8.4,.85,dark);
        g.ball(0,0,49.7,1.25,1.25,.8,dark);
    }else if(hat==='beanie'){
        g.ball(0,0,42,13.3,13,8.4,c,SOFT,20);
        g.post(0,0,39.3,3.9,13.9,dark,SOFT,13.7,24);
        g.ball(0,0,51.4,3.1,3.1,3.1,CREAM);
    }else if(hat==='santa'){
        g.post(0,0,42,7.4,13,c,SOFT,8.4,20);
        chain(g,[[0,0,48.5],[1.6,-.6,53]],7.4,c);
        g.rod([1.6,-.6,53],[7.6,-1.8,57.4],6,c,SOFT,3,14);
        g.rod([7.6,-1.8,57.4],[13.4,-2.4,53.6],3,c,SOFT,1.6,12);
        g.ball(13.8,-2.4,52,2.9,2.9,2.9,FUR);
        hoop(g,0,0,41.6,12.7,12.4,2.2,FUR,SOFT,22);
    }else if(hat==='witch'){
        g.post(0,0,40.7,1,18,c,SOFT,17.4,28);
        g.post(0,0,41.4,8,11.6,c,SOFT,6.6,20);
        g.rod([0,0,49.2],[.6,-.4,56],6.7,c,SOFT,2.9,14);
        g.rod([.6,-.4,56],[5.4,-1.4,59.4],2.9,c,SOFT,.5,10);
        g.post(0,0,41.7,2.4,11.9,tone(c,.5),SOFT,10.5,20);
        g.box(-2,10.3,41.8,4,1.6,2.6,GOLD,.5,METAL);
    }else if(hat==='sunhat'){
        g.post(0,0,40.4,.95,19.4,c,SOFT,18.8,30);
        g.ball(0,0,41.4,12.4,12.1,7.4,c,SOFT,20);
        g.post(0,0,41.2,2.5,12.6,tone(c,.6),SOFT,12.1,22);
        for(const x of [2.2,4.8])g.rod([x,-12.2,42],[x*1.3,-17.6,39],1,tone(c,.6),SOFT,.8,7);
    }else if(hat==='crown'){
        const z=rest-3.6,r=9.5;
        g.post(0,0,z,4.4,r,c,METAL,r+.35,24);
        g.ball(0,0,z+4.2,8.3,8.3,1.15,tone(c,.62));
        for(let i=0;i<8;i++){
            const x=Math.sin(i*TAU/8),y=Math.cos(i*TAU/8),h=i%2?3.4:4.9;
            g.rod([x*(r-.5),y*(r-.5),z+3.8],[x*(r+.75),y*(r+.75),z+4.4+h],2.1,c,METAL,.55,8);
            g.ball(x*(r+.8),y*(r+.8),z+4.9+h,.95,.95,.95,light,METAL,8);
            g.ball(x*(r+.25),y*(r+.25),z+2.3,1.05,1.05,1.2,i%2?'#42a5f5':JEWEL,GLAZE,8);
        }
    }else if(hat==='tiara'){
        const at=(a,h)=>[11*Math.cos(a),1.4+12.4*Math.sin(a),rest-4.9+2.7*Math.sin(a)+h];
        chain(g,along(16,t=>at(t*PI,0)),.95,c,METAL);
        for(let i=-3;i<=3;i++){
            const a=PI/2+i*.29,h=[7,4.8,3.5,2.4][Math.abs(i)];
            g.rod(at(a,.3),at(a,h),1.35,c,METAL,.55,8);
            g.ball(...at(a,h),i?.8:1.25,i?.8:1.25,i?.8:1.25,i?light:'#ff6d00',GLAZE,8);
        }
    }else if(hat==='headband'){
        for(const z of [38.7,40.3])hoop(g,0,.3,z,12.35,12.9,1.25,c,SOFT,22);
        g.ball(0,-13.3,39.5,2,1.3,1.9,dark);
        for(const s of [-1,1])g.rod([s*.8,-13.6,39],[s*2.6,-15.2,34.6],1.15,c,SOFT,.8,8);
    }else if(hat==='goggles'){
        hoop(g,0,.3,41.2,12.2,12.5,1.05,c,SOFT,22);
        for(const s of [-1,1]){
            g.rod([s*4.9,11.8,41.4],[s*5.2,15.4,42],4.2,'#37474f',METAL,4.2,18);
            g.rod([s*5.2,15.3,42],[s*5.24,15.8,42.05],3.35,'#81d4fa',GLAZE,3.35,18);
            g.ball(s*5.2-1.1,15.8,43.3,.85,.25,.6,'#ffffff',LIGHT,8);
        }
        g.rod([-1.4,14.4,42],[1.4,14.4,42],.95,'#37474f',METAL);
    }else if(hat==='headset'){
        chain(g,along(14,t=>[12.4*Math.cos(t*PI),-.5,33+(rest+.6-33)*Math.sin(t*PI)]),.95,c);
        for(const s of [-1,1])g.ball(12.7*s,-.3,32.6,2.1,3.7,4.2,c,GLAZE,12);
        chain(g,[[-13,1.6,30.6],[-11.8,8.4,27.6],[-6.6,12.2,27.2]],.5,'#546e7a',METAL);
        g.ball(-6,12.4,27.2,1.5,1.2,1.2,INK,SOFT,8);
    }else if(hat==='bow'){
        const z=rest+1.4,y=4.6;
        for(const s of [-1,1]){
            g.ball(s*4.5,y,z+.5,4.3,2,3.4,c,SOFT,12,-s*.3);
            g.ball(s*4.9,y+1.2,z+.5,2.4,1.3,1.8,dark,SOFT,10,-s*.3);
            g.rod([s*.9,y,z-.4],[s*4,y+2.6,z-3.4],1.35,c,SOFT,.9,8);
        }
        g.ball(0,y+.6,z,1.9,2,2,dark);
    }
}
function head(g,f){
    const a=f.app,skin=a.skinTone||'#f1b489',style=a.hairStyle||'short',hair=C.mix(a.hairColor||'#47372c','#ad735b',.14),eyes=a.eyeColor||INK;
    const suit=a.costume&&a.costume!=='none'?a.costume:null;
    const courier=f.extras&&f.extras.courier,hat=courier||suit?null:a.headwear;
    // hair lies flat under a cap or a hood; small headwear leaves it as it is
    const tucked=courier||suit||COVERING.has(hat);
    const fringe=a.hairHighlight||tone(hair,1.08),shade=tone(hair,.82);
    const happy=f.expr==='happy',focused=f.expr==='focused',wide=f.expr==='surprised',sad=f.expr==='sad';
    const at=(x,z,lift=.16)=>[x,faceY(x,z)+lift,z];
    g.post(0,0,17,11,3.92,tone(skin,.93),SOFT);
    if(suit==='ghost'){sheet(g,f);return}
    sculpt(g,skin,happy,a.facialHair,a.facialHairColor||hair);
    for(let sign of [-1,1]){
        const x=4.32*sign;
        g.ball(10.57*sign,.05,32.35,1.68,1.48,2.64,tone(skin,.96),SOFT,10,.11*sign);
        g.ball(11.17*sign,1.28,32.4,.77,.37,1.45,tone(skin,.81),SOFT,8,.11*sign);
        if(happy||f.closed||f.expr==='sleepy'){
            const mid=at(x,happy?34.13:33.22);
            for(let s of [-1,1])g.rod(mid,at(x+s*(happy?1.85:1.6),happy?33.05:33.57),happy?.52:.42,eyes,SOFT,.32,7);
        }else{
            const h=focused?1.12:wide?1.89:1.58,z=33.77+(f.expr==='stuck'?.44:f.expr==='waiting'?.62:0);
            g.ball(x,faceY(x,z)+.08,z,1.19,.54,h,eyes,GLAZE,14,0,-.23*sign);
            g.ball(x+.25,faceY(x,z)+.57,z+h*.4,.34,.19,.36,'#fff',LIGHT,8);
            if(a.lashes)g.rod(at(x+sign*.42,z+h*.73,.32),at(x+sign*1.8,z+h*.97),.28,eyes,SOFT,.09,6);
        }
        const brow=a.eyebrowStyle,weight=brow==='thin'||brow==='arched'?.255:.41;
        const rise=wide?.8:focused?-.42:f.expr==='stuck'?.48*sign:f.expr==='waiting'?.95:0;
        const slant=(focused||f.expr==='angry')?.74:sad?-.72:brow==='angular'?.5:.16;
        const peak=at(x+sign*.36,36.98+rise+(brow==='arched'?.45:0));
        g.rod(at(x-sign*1.89,36.67+rise-slant),peak,weight,shade,SOFT,weight*.95,8);
        g.rod(peak,at(x+sign*1.94,36.59+rise+slant*.46),weight,shade,SOFT,.12,8);
        if(a.glasses&&a.glasses!=='none'){
            const c=a.glassesColor||INK;
            const boxy=a.glasses!=='round',bend=v=>boxy?Math.sign(v)*Math.pow(Math.abs(v),.45):v;
            const pt=j=>{const u=bend(Math.cos(j*TAU/16)),v=bend(Math.sin(j*TAU/16));return [x+3.48*u,11.15-sign*.83*u,33.79+(boxy?2.5:2.83)*v]};
            if(a.glasses==='sunglasses')for(const dx of [-1.2,0,1.2])g.ball(x+dx,10.95-sign*.24*dx,33.79,2.35,.62,2.45,'#171b21',GLAZE,14,0,-.23*sign);
            for(let j=0;j<16;j++)g.rod(pt(j),pt(j+1),.33,c,METAL,.33,5);
            g.rod([0,11.86,34.1],[sign*1.06,11.94,34.13],.34,c);
            g.rod([sign*7.76,10.3,34.1],[sign*10.78,1,34.41],.35,c,METAL);
        }
    }
    const lip=a.lipColor||'#723f36',mouth=f.mouth;
    if(happy&&!mouth){
        // an open smile, flat on top
        g.ball(0,faceY(0,28.8)+.06,28.85,2.35,.4,1.15,lip,SOFT,14);
        g.rod(at(-2.3,29.55,.3),at(2.3,29.55,.3),.42,'#fff6ee',SOFT,.42,7);
    }else if(mouth==='open'||mouth==='talk'||mouth==='half'||mouth==='laugh'||(!mouth&&wide)){
        g.ball(0,faceY(0,29.31)+.09,29.31,mouth==='laugh'?2.26:1.5,.38,mouth==='half'?.62:1.38,lip,SOFT,12);
    }else{
        const flat=focused||mouth==='closed'||mouth==='talkShut',smile=happy||mouth==='smile';
        const slope=flat?0:sad?-.71:smile?.89:.53;
        for(let s of [-1,1]){
            const mid=at(s*1.23,29.05+slope*.22);
            g.rod(at(0,29.05),mid,.256,lip,SOFT,.24,7);
            g.rod(mid,at(s*(smile?2.47:2.03),29.05+slope),.25,lip,SOFT,.14,7);
        }
    }
    if(a.facialHair&&a.facialHair!=='none'){
        const c=a.facialHairColor||hair;
        if(a.facialHair!=='stubble')for(let s of [-1,1]){
            g.rod(at(s*.04,30.72,.42),at(s*2.1,30.6,.33),.74,c,SOFT,.82,9);
            g.rod(at(s*2.1,30.6,.33),at(s*4.1,29.9,.24),.82,c,SOFT,.3,9);
        }
    }
    if(style!=='bald'&&!HOODED.has(suit)){
        const long=/long|wavy|locs|braids/.test(style),close=/buzz|fade/.test(style);
        if(style!=='mohawk'||tucked){
            g.ball(0,-2.42,close?38:37.8,11.93,10.45,tucked?6.6:close?7.53:9.19,hair,SOFT,20);
            g.ball(0,1,tucked?39.54:40.71,11.52,10.36,tucked?5:close?5.44:6.72,hair,SOFT,18);
        }
        if(long||/medium|bob|curtains/.test(style)){
            let h=long?14:9;
            g.ball(0,-7.1,37-h*.51,12.17,6.8,h,shade,SOFT,18);
            for(let i=-3;i<=3;i++){
                let z=37-h*.53-(i%2)*.65;
                g.ball(i*3.47,-11.6+.034*i*i*10,z,3.55,2.38,h*.944,tone(hair,1-i%3*.03),SOFT,10,style==='wavy'?Math.sin(i*2)*.22:0);
            }
            for(let s of [-1,1])g.ball(s*10.8,0,35-h*.29,2.52,6,h*.83,hair,SOFT,12);
        }
        if(!tucked&&/curly|afro/.test(style)){
            for(let i=0;i<17;i++){
                let t=i*2.4,l=Math.sqrt(i/17);
                g.ball(Math.cos(t)*l*11,-2+Math.sin(t)*l*10,44-7*l*l,5,4.6,style==='afro'?7:4.8,i%2?hair:fringe,SOFT,10);
            }
        }else if(!tucked&&/spiky|mohawk/.test(style)){
            for(let i=-3;i<=3;i++){
                let x=style==='spiky'?i*2.92:0,y=style==='spiky'?2*Math.cos(i):i*3;
                g.rod([x,y,41],[x*1.17,y-1.6,50-Math.abs(i)],3.57,i%2?hair:fringe,SOFT,.28,9);
            }
        }else if(!tucked&&!close&&style!=='slickback'){
            const part=style==='sidepart'?-1:1;
            if(style==='curtains'){
                for(let s of [-1,1])forelock(g,[s*10,5.3,34.8],[s*7,13.3,41.6],[0,5,45],3.12,3.1,fringe);
            }else{
                forelock(g,[-9.9*part,5.6,36.63],[-5*part,13.04,40.56],[5.2*part,5.8,44.6],2.85,2.49,hair);
                forelock(g,[-9.7*part,5.56,38.01],[-4*part,14.38,43.16],[5.7*part,4.4,44.2],3.06,3.54,fringe);
                forelock(g,[10.38*part,4.38,35.87],[9.4*part,10.85,41.22],[3.84*part,5.3,44.6],2.83,2.51,hair);
            }
        }
        if(style==='bun')g.ball(0,tucked?-11:-8,tucked?35.1:45.4,6.54,6.47,6.31,hair);
        if(style==='ponytail')g.ball(0,-13.2,34.9,5.2,5.7,11.62,hair,SOFT,14,.32,PI/2);
        if(style==='pigtails')for(let s of [-1,1])g.ball(12*s,-6,31,4,4.5,8.9,hair,SOFT,12,-s*.29);
    }
    if(hat&&hat!=='none')headwear(g,hat,a.headwearColor||(hat==='headset'?'#37474f':'#888888'),style);
}
// A continuous shirt. Each shoulder narrows from the chest to the round top of the arm, just inside it, and points in no
// direction of its own: an arm that hangs, reaches out or goes up grows out of the same place (SEAM in from the rig's
// joint, SLEEVE_Z high), without a step.
// Each row: z at the centre, width/depth radii, lateral offset and slope.
const SLEEVE_Z=19.05+RISE, SEAM=.62;
function cloth(g,color,profile,n,sign=1,material=SOFT){
    const rounded=t=>Math.sign(t)*Math.pow(Math.abs(t),.75);
    const rings=profile.map(([z,w,d,x=0,fall=0])=>Array.from({length:n},(_,i)=>{
        const t=i*TAU/n,dx=w*rounded(Math.cos(t));
        return [sign*x+dx,d*rounded(Math.sin(t)),z-sign*fall*dx];
    }));
    g.surface(color,material);
    const last=rings.length-1;
    for(let i=0;i<=last;i++){
        let ring=rings[i];
        for(let j=0;j<n;j++){
            const p=ring[j],u=tangent(ring[(j+n-1)%n],p,ring[(j+1)%n]);
            const v=tangent((rings[i-1]||ring)[j],p,(rings[i+1]||ring)[j]);
            const normal=i===0?[0,0,-1]:i===last?unit([sign*(profile[i][4]||0),0,1]):unit(cross(u,v));
            g.vertex(...p,...normal);
        }
        if(i===0||i===last)g.cap(n,i===0);
    }
    g.join(n,last);
}
function torso(g,f){
    const c=f.tc.torso,a=f.app,w=f.isF?8.65:10,hem=a.shirtStyle==='labcoat'?8:12;
    // Anchor the hem at the hips. Only lengthen the fabric below the yoke,
    // so the slope, neckline, button sizes and sleeve shape stay intact.
    const z=RISE;
    cloth(g,c,[
        [hem,w-2.06,4.8],[hem+.9,w-1.16,5.44],[16.4,w-1.36,5.56],
        [17.3+z,w-.74,5.83],[19.85+z,w-.02,5.76],[21.03+z,w-.6,5.3],
        [21.7+z,w-2.48,4.68],[22.2+z,4.4,4.08]
    ],20);
    const sx=f.isF?10:12;
    for(let s of [-1,1]){
        limb(g,[s*(sx-6.5),0,SLEEVE_Z+.12],[s*(sx-SEAM),0,SLEEVE_Z],2.92,armRadius(f.isF)*.975,c,c,14);
    }
    g.post(0,0,21.7+z,.76,4.25,f.tc.shade,SOFT,4.12,16);
    if(f.intern){
        const badge=13.7+z*.55;
        for(let s of [-1,1])g.rod([s*3.78,4.61,21.37+z],[s*1.51,6.14,badge+4.67],.34,'#1e88e5');
        g.box(-2.25,5.64,badge,4.5,.86,5,CREAM,.34);
        g.box(-1.98,6.43,badge+3.38,3.96,.16,.92,'#1e88e5');
        g.box(-1.36,6.43,badge+1.66,2.72,.16,.55,'#90a4ae');
    }
    if(a.shirtStyle==='suit'||a.shirtStyle==='blouse'||a.shirtStyle==='vest'||a.shirtStyle==='labcoat'){
        for(let side of [-1,1])g.rod([side*3.6,4.26,21.6+z],[0,5.87,17.87+z],.8,CREAM,SOFT,.6);
        const topButton=16.5+z;
        for(let i=0;i<3;i++)g.ball(0,5.54+i*.12,14.6+i*(topButton-14.6)/2,.41,.36,.41,BRASS,METAL,6);
    }
    const suit=a.costume&&a.costume!=='none'?a.costume:null,accent=f.tc.acc||f.tc.shade;
    // a band round the body: the shirt's own contour, a little wider
    const body=[[hem,w-2.06,4.8],[hem+.9,w-1.16,5.44],[16.4,w-1.36,5.56],[17.3+z,w-.74,5.83],[19.85+z,w-.02,5.76]];
    const around=h=>{let i=1;while(i<body.length-1&&body[i][0]<h)i++;const p=body[i-1],q=body[i],t=Math.max(0,Math.min(1,(h-p[0])/(q[0]-p[0])));return [p[1]+(q[1]-p[1])*t,p[2]+(q[2]-p[2])*t]};
    const band=(lo,hi,color,grow=.28)=>cloth(g,color,[lo,hi].map(h=>{const [bw,bd]=around(h);return [h,bw+grow,bd+grow]}),20);
    if(suit==='santa'){
        band(hem+.2,hem+1.9,FUR,.55);band(15.1,17.3,INK,.42);
        g.box(-1.9,5.5,14.8,3.8,1,2.8,GOLD,.5,METAL);g.box(-1,6.3,15.5,2,.3,1.4,INK,.2);
        g.box(-1.2,5.35,17.6,2.4,.85,7.2,FUR,.5);
    }else if(suit==='astronaut'){
        band(hem+.3,hem+1.7,'#90a4ae',.5);
        g.box(-4.4,5.1,15.8,8.8,1.5,5.6,'#cfd8dc',.6);g.box(-3.5,6.45,18.2,4,.3,2.2,'#1565c0',.2,LIGHT);
        for(const [x,c] of [[1.5,JEWEL],[3.2,'#43a047']])g.ball(x,6.6,19.3,.65,.4,.65,c,LIGHT,8);
        g.box(-3.5,6.45,16.6,7,.25,.8,'#90a4ae',.1);
    }else if(suit==='dino'){
        g.ball(0,2.1,18.4,6.3,4.4,6.4,'#c5e1a5',SOFT,16);
        for(let i=0;i<3;i++)g.box(-3.6,6.25-Math.abs(i-1)*.45,15.6+i*2.5,7.2,.3,.4,'#9ccc65',.1);
        g.rod([0,-4,14.4],[0,-10.4,10.4],3.1,f.tc.torso,SOFT,1.5,12);g.rod([0,-10.4,10.4],[2.6,-14,11.8],1.5,f.tc.torso,SOFT,.4,10);
    }else if(!suit&&a.shirtStyle==='sweater'){
        band(hem+.05,hem+1.7,accent,.35);band(16,17,accent,.12);band(18.6,19.6,accent,.12);
        g.post(0,0,21.2+z,1.9,5,accent,SOFT,4.5,18);
    }else if(!suit&&a.shirtStyle==='hoodie'){
        g.ball(0,-4.7,21+z,w-.7,4.3,3.1,accent);band(hem+.05,hem+1.5,accent,.3);
        g.box(-4.4,5.15,13.6,8.8,1,3.7,accent,.6);
        for(const s of [-1,1]){g.rod([s*1.7,4.9,21+z],[s*1.95,6.2,16.6+z],.36,FUR,SOFT,.36,7);g.ball(s*1.95,6.25,16.4+z,.55,.45,.65,FUR,SOFT,7)}
    }
    if(!suit&&a.neckwear&&a.neckwear!=='none'){
        const tie=a.neckwearColor||'#ce5254';
        if(a.neckwear==='necklace'){
            chain(g,along(12,t=>[5*Math.cos(t*PI),3.2+3*Math.sin(t*PI),21.4+z-4.6*Math.sin(t*PI)]),.4,tie,METAL);
            g.ball(0,6.5,16.1+z,1.1,.7,1.3,tie,METAL,10);
        }else if(a.neckwear==='scarf'){
            const fold=tone(tie,.84);
            hoop(g,0,.5,21.3+z,5.6,5.1,1.75,tie,SOFT,18);hoop(g,0,.6,19.9+z,6,5.5,1.3,fold,SOFT,18);
            g.rod([3,5.9,20+z],[3.7,6.7,13.2],1.65,tie,SOFT,1.95,12);g.box(1.9,6.1,12.2,3.7,1.5,1.2,fold,.3);
        }else{
            g.ball(0,5.15,20.31+z,1.55,1.07,1.56,tie);
            if(a.neckwear==='bowtie')for(let s of [-1,1])g.ball(2.4*s,5.4,20.2+z,2.1,1.05,2,tie);
            else g.rod([0,5.87,19.78+z],[0,5.86,14.4],.81,tie,SOFT,1.38);
        }
    }
}
// A single rounded limb instead of a cylinder and two spheres with
// coincident rims. The normals and triangles continue across both bends.
function limb(g,a,b,r,end,color,from=color,n=10){
    const axis=b.map((x,i)=>x-a[i]),length=Math.hypot(...axis);
    if(length<.01)return;
    const w=unit(axis),u=unit(cross(w,Math.abs(w[2])>.92?[0,1,0]:[0,0,1])),v=cross(w,u);
    for(let k=0;k<8;k++){
        g.surface(k>3?color:from,SOFT);      // (from the shirt's colour at the shoulder into the sleeve's)
        const upper=k>3,angle=(upper?k-4:k-3)*.46;
        const z=Math.sin(angle),d=Math.cos(angle),p=upper?b:a,R=upper?end:r;
        for(let i=0;i<n;i++){
            const x=d*Math.cos(TAU*i/n),y=d*Math.sin(TAU*i/n);
            const nx=u[0]*x+v[0]*y+w[0]*z,ny=u[1]*x+v[1]*y+w[1]*z,nz=u[2]*x+v[2]*y+w[2]*z;
            g.vertex(p[0]+R*nx,p[1]+R*ny,p[2]+R*nz,nx,ny,nz);
        }
        if(k===0||k===7)g.cap(n,k===0);
    }
    g.join(n,7);
}
// Shared sleeve profile for full poses and the separately cached dance bones.
// Match the shirt yoke, round the joint and taper only toward the wrist.
function armRadius(slim){return slim?2.34:2.48}
function sleevePart(g,a,b,slim,color,hand,shirt){
    const r=armRadius(slim),elbow=r*.91;
    if(hand){
        limb(g,a,b,elbow*.985,r*.8,color,color,14);     // (round at the elbow too: the two halves meet at any angle)
        g.ball(...b,2.32,2.44,2.3,hand,SOFT,10);
    }else limb(g,a,b,r,elbow,color,shirt||color,14);
}
function openHand(g,[x,y,z],side,color){
    // An upright palm and thumb, still readable at office scale.
    g.ball(x,y,z+1.8,2.12,1.45,2.35,color,SOFT,8);
    g.ball(x-side*1.95,y,z+.75,1.03,1.15,1.35,color,SOFT,8);
}
function arms(g,f,k){
    const slim=k[3]==='F';
    // A split pose (e.g. wave/hang) has a separate free hand on each side.
    // Keep the shared desk, gesture and contact targets where they are.
    const [left,right=left]=(f.pose||k[4]||'').split('/'),hands=[];
    for(let [sh,el,hd] of f.arms){
        const side=Math.sign(sh[0]),seam=[sh[0]-SEAM*side,sh[1],SLEEVE_Z];
        const pose=side>0?left:right;
        // Refit only the free limbs and contacts on the rescaled head.
        // Points are local copies: other graphics modes still own the source rig.
        if(pose==='hang'||pose==='swing'){
            hd=[hd[0]-.33*side,hd[1]+.84,hd[2]-1.45];
            el=[el[0]-.12*side,el[1]-.45,(SLEEVE_Z+hd[2])/2];
        }else if(pose==='typeHigh'){
            // Raise the shoulders, not the keys of a standing desk.
            hd=[hd[0],hd[1],hd[2]-LEG_RISE];
        }else if(pose==='chin'){
            el=[side*8.45,6.75,21.95];
            hd=[hd[0]*.58,7.65,23.3+RISE];
        }else if(pose==='scratch'){
            el=[side*14.4,3,28.8];
            hd=[side*10.6,3.2,35.2];
        }else if(pose==='headBehind'){
            hd=[hd[0],-8,hd[2]+1.6];
        }else if(pose==='drink'){
            el=[side*9.5,6.75,23];
            hd=[4.15*side,11.12,28.64];
        }
        sleevePart(g,seam,el,slim,k[1],null,f.shirt);
        sleevePart(g,el,hd,slim,k[1],k[2]);
        if(f.palms&&f.palms[hands.length])openHand(g,hd,side,k[2]);
        hands.push(hd);
    }
    if(f.props&&f.props.length)carry(g,f.props,hands,[left,right]);
}
function shoeRadius(slim){return slim?4.1:4.48}
// Smooth soles are wider and the uppers taller than the voxel blocks. Lift
// the pelvis, never the floor; aim the trouser cuff at the rolled shoe.
const LEG_RISE=2, ROLL=.23, HEEL=-4.15, LENGTH=11.52, SOLE=1.16;
function shoePivot(tip){
    const bevel=SOLE*.49;
    return tip>0?HEEL+bevel:tip<0?HEEL+LENGTH-bevel:0;
}
function danceLeg(L,spread){
    const toe=L.toe||0,ax=L.f[0]+L.side*spread,angle=toe*ROLL;
    const p=shoePivot(toe),c=Math.cos(angle),s=Math.sin(angle),d=-.32-p,h=3.44;
    const ankle=[ax,L.f[1]+p+c*d-s*h,L.f[2]+s*d+c*h];
    const hip=[L.hip[0],L.hip[1],L.hip[2]+LEG_RISE];
    // Preserve the original knee bend, but distribute it over the space
    // between hip and shoe collar rather than the distance to the floor.
    const knee=[(hip[0]+ankle[0])*.5+(L.k[0]-(L.hip[0]+L.f[0])*.5)*.64,
                (hip[1]+ankle[1])*.5+(L.k[1]-(L.hip[1]+L.f[1])*.5)*.64,
                (hip[2]+ankle[2])*.5];
    return {hip,knee,ankle};
}
S.smoothArmFit={seam:SEAM,z:SLEEVE_Z,radius:armRadius};
S.smoothLegFit={
    rise:LEG_RISE,danceLeg,seam:SEAM,
    spread(legs,slim){
        const width=2*shoeRadius(slim)+.48;
        return Math.max(0,(width-(legs[1].f[0]-legs[0].f[0]))*.5);
    }
};
// The same shoe last for idle, stride, sitting and dance. The broad toe
// rolls down from a higher padded heel; the contrasting sole stays flat.
// Build lengthwise with cloth's contoured rings, then turn toward local +Y.
function shoeForm(g,x,y,z,r,color,tip=0){
    // One continuous surface, including the outsole: no separate shells
    // crossing at the toe. The first three rings carry the sole colour.
    const start=g.p.length,bevel=SOLE*.49,half=LENGTH/2,mid=HEEL+half;
    cloth(g,color,[
        [0,half-bevel,r-bevel,mid],
        [bevel,half,r,mid],
        [SOLE-.24,half,r,mid],
        [SOLE,half-.08,r-.08,mid],
        [1.26,5.72,r-.04,1.61],
        [2.18,5.61,r-.06,1.61,.073],
        [3.24,5.02,r-.41,1.14,.119],
        [4.04,3.47,r-.78,.03,.128],
        [4.75,2.87,r-1.09,-.32,.03]
    ],16,1,GLAZE);
    // Toe/heel rolls pivot at the sole, not through the ankle.
    const angle=tip*ROLL,c=Math.cos(angle),s=Math.sin(angle);
    const pivot=shoePivot(tip),rubber=tone(color,.64);
    for(let i=start,j=start/4*3;i<g.p.length;i+=4,j+=3){
        const d=g.p[i]-pivot,h=g.p[i+2],nx=g.n[j],nz=g.n[j+2];
        if(h<SOLE){
            g.c[i]=rubber[0];g.c[i+1]=rubber[1];g.c[i+2]=rubber[2];
            g.p[i+3]=SOFT*8;
        }
        g.p[i]=x-g.p[i+1];
        g.p[i+1]=y+pivot+c*d-s*h;
        g.p[i+2]=z+s*d+c*h;
        g.n[j]=-g.n[j+1];g.n[j+1]=c*nx-s*nz;g.n[j+2]=s*nx+c*nz;
    }
}
function legs(g,k){
    const [,p,shoe,gender,pose,step,z]=k,seat=+z,walk=pose==='walk',lie=pose==='lie';
    const sit=pose==='sit'||pose==='sitDeep'?S.chars.seatedLeg(seat):null;
    const w=gender==='F'?3.17:3.55,rise=sit||lie?0:LEG_RISE;
    g.box(-8,-4,sit||lie?seat:9+rise,16,8,6,p,2.4,SOFT);
    for(let s of [-1,1]){
        const x=s*(w+1),y=sit?sit.ankle:lie?20:walk?4*S.chars.walkPhase(step)*s:0;
        const up=sit?sit.sole:lie?seat:walk&&(y<0||(+step===2&&s>0)||(+step===0&&s<0))?1:0;
        if(sit||lie)g.rod([x,0,seat+2.6],[x,sit?sit.knee:y,seat+2.6],w,p,SOFT,w*.87);
        if(!lie)g.rod([x,sit?sit.knee:0,sit?seat+2.6:12+rise],[x+s*.32,y-.32,up+3.44],w*.94,p,SOFT,w*.77);
        if(sit)g.ball(x,sit.knee,seat+2.6,w*.94,w*.94,w*.94,p,SOFT,8);
        shoeForm(g,x+s*.49,y,up,shoeRadius(gender==='F'),shoe);
    }
}
function sofa(g,f){
    let L=f.type==='couch',w=L?160:168,c=f.fabric||(L?'#475674':'#78868e'),shade=tone(c,.77);
    for(let x of [5,w-5,80])for(let y of [4,35])g.post(x,y,0,4,2.2,DARK,WOOD);
    g.box(0,0,3,w,39,6.7,shade,3,SOFT);
    g.box(0,0,6,w,9,19,shade,4,SOFT);
    let span=(w-16)/4;
    for(let i=0;i<4;i++){
        let x=8+span*i;
        g.box(x,9,8,span-.45,31,6.1,c,3.8,SOFT);
        g.box(x,3.5,12,span-.35,10,15,tone(c,1.05),4.7,SOFT);
        for(let j of [10,span-10])g.ball(x+j,13.56,20,.8,.35,.83,shade,SOFT,6);
    }
    if(L){
        g.box(120,37,3,40,40,6.25,shade,3,SOFT);
        g.box(120,40,8,32,37,6.1,c,3.8,SOFT);
        g.post(155,73,0,4,2,DARK);
    }
    g.box(-.5,0,5,9,40,15,shade,4,SOFT);
    g.box(w-8,0,5,8.5,L?77:40,16,shade,4,SOFT);
    for(let x of [16,w-17]){
        let pillow=x===16?'#e3a154':'#f1dec0';
        g.ball(x,17,19,8.7,5.62,8.2,pillow,SOFT,16,.39,x===16?-.6:-2.54);
        g.ball(x,22.67,19,1,.45,1,tone(pillow,.78),SOFT,8);
    }
}
function table(g,f){
    let meeting=f.type==='meetingTable',end=f.type==='endTable';
    let [x,y,w,d,h]=meeting?[36,40,168,52,21]:end?[0,-6,20,20,13]:[0,4,64,24,12];
    for(let i of [0,1])for(let j of [0,1]){
        let a=x+4+i*(w-8),b=y+4+j*(d-8),r=meeting?2.55:1.38;
        g.rod([a,b,0],[a+(1-i*2)*2,b+(1-j*2)*2,h-2],r*.75,DARK,WOOD,r);
        g.post(a,b,0,1.8,r*.82,BRASS,METAL);
    }
    g.box(x+3,y+3,h-4,w-6,d-6,2.2,DARK,2,WOOD);
    g.box(x,y,h-2.55,w,d,2.55,'#bc8868',meeting?8:4,WOOD);
    if(end){plant(g,10,4,h,.68,false);return}
    g.box(x+19,y+8,h,13,9,.55,'#f7eddf',.4);
    for(let i=0;i<4;i++)g.box(x+21,y+9+i*1.61,h+.55,8,.35,.08,STEEL,.06);
    mug(g,x+10,y+11,h,'#e6ba67');
    if(meeting){
        g.box(102,58,h,30,17,1.25,'#acb9c3',1,METAL);
        g.box(103,57,h+1,28,1.6,17,INK,.7);
        g.box(104,58.52,h+2,26,.15,15,'#2a4663',.07,GLAZE);
        for(let i=0;i<5;i++)g.box(105,60+i*1.98,h+1.26,24,1.5,.26,INK,.18);
        plant(g,146,63,h,.76,false);
        mug(g,177,77,h,CREAM);
        for(let x of [76,167])g.box(x,48,h,15,12,.7,'#e2e6ef',.65);
    }else g.box(35,10,h,17,11,1.63,'#3d675f',.71);
}
function lamp(g,x,y,z,off){
    g.post(x,y,z,1.71,6,INK,METAL,4.5);
    g.post(x,y,z+1.4,23,1.02,BRASS,METAL);
    g.post(x,y,z+22,12,9,off?'#c9ab8c':'#ffdb93',off?SOFT:LIGHT,5.8,24);
    g.post(x,y,z+33.85,.52,6,BRASS,METAL);
}
function shelf(g,f){
    const palette=['#538984','#8e4533','#295264','#c0825c','#cf9d48','#683e46','#e0caa6'];
    g.box(.9,58.8,.7,48.2,1.4,51.6,DARK,.4,WOOD);
    for(let x of [0,47])g.box(x,58,0,3,16,54,OAK,1,WOOD);
    for(let k=0;k<4;k++)g.box(0,57.5,1+17*k,50,17,2,OAK,1,WOOD);
    for(let i=0;i<3;i++)for(let j=0;j<10;j++){
        let x=3.5+4.25*j,z=3+17*i,h=9+(j*3+i*7)%6,y=f.state===1&&i===1&&j===3?67:60;
        let c=palette[(i*3+j*5)%7];
        g.box(x,y,z,4,12,h,c,.6);
        g.box(x+.34,y+.5,z+h-.19,3.32,11,.23,CREAM,.11);
        g.box(x+.43,y+11.93,z+h-3.4,3.1,.27,.91,BRASS,.12);
    }
    plant(g,9,66,54,.35,false);
}
function fixture(g,f,k){
    let state=f.state,effect=f.effect||"";
    switch(f.type){
    case 'couch':case 'engLounge':sofa(g,f);break;
    case 'meetingTable':case 'coffeeTable':case 'endTable':table(g,f);break;
    case 'floorLamp':lamp(g,0,1,0,state===1);break;
    case 'bookshelf':shelf(g,f);break;
    case 'tv':
        g.box(1,23,1,48,12,8,DARK,1.45,WOOD);g.box(0,22,8,50,14,2,OAK,1,WOOD);
        for(let x of [5,42])g.box(x,24,10,3,10,2,INK,.75);
        g.box(0,26,11,50,3,30,INK,1.43);
        g.box(1.2,28.93,12.65,47.6,.26,27.2,'#354052',.1,DISPLAY);
        g.ball(46,29.04,11.85,.54,.24,.38,state?'#71eaaa':'#a24e40',state?LIGHT:SOFT,8);
        break;
    case 'filingCabinet':
        g.box(.5,25,0,27,21,35,'#8c9ba5',1.8,GLAZE);
        g.box(0,24,34,28,24,2,'#bdc5c9',1.4);
        for(let i=0;i<3;i++){
            let z=1.4+11*i,y=state===3-i?57:46;
            if(y>46)g.box(2,45,z,24,12,9,STEEL,1);
            g.box(1.43,y-1,z,25,2,10,'#bac3ca',1);
            g.box(10,y+1,z+5,8,1.1,1.3,STEEL,.49,METAL);
            g.box(11,y+1,z+1.4,6,.23,2.4,CREAM,.1);
        }break;
    case 'interactiveWindow':case 'window':{
        let h=f.type==='window'?40:44;
        g.box(-3,0,-h-3,42,3,h+6,'#eeeeea',1.38);
        // (glass and bars on both sides: a window is seen from outside as well)
        for(let [glass,bar] of [[2.82,3.8],[-.9,-1.6]]){
            g.box(0,glass,-h,36,1.1,h,'#ceeaff',.52,GLASS);
            g.box(17,bar,-h,2,1.4,h,CREAM,.66);
            g.box(0,bar+.05,-h/2,36,1.3,1.64,CREAM,.6);
        }
        g.box(-4,0,-h-4,44,7,2.4,CREAM,1.15);break}
    case 'trashCan':{
        g.post(0,8,0,12,5.9,STEEL,METAL,7.4);
        g.post(0,8,11.2,1.7,7.9,INK,METAL);
        g.post(0,8,12.86,.15,6.7,'#171b22');
        for(let i of [-1,1])g.ball(i*3,8-i,13,2.25,2.63,1.61,i<0?CREAM:'#bbc6d2',SOFT,8);
        const hop=effect[0]==='b'?Number(effect[1])/6:0;
        g.ball(-1+10*hop,7+8*hop,14-12*hop+9*Math.sin(PI*hop),2.31,2.1,2,'#fffaf0',SOFT,10,hop*PI);
        break}
    case 'whiteboard':
        for(let x of [4,23])for(let y of [26,41]){
            g.rod([x,y,1],[x,37,15],.84,STEEL,METAL);g.ball(x,y,1.4,1.6,1.4,1.4,INK);
        }
        g.box(0,35,10,28,3,29,STEEL,1.4,METAL);g.box(.88,37.9,11,26.2,.56,27,'#fffdf7',.27);
        boardInk(g,state);
        g.box(4,38,10,20,3,1.6,STEEL,.71);
        for(let i=0;i<3;i++)g.rod([6+i*6,40,12.1],[10+i*6,40,12.1],.51,['#c45252','#4277b0','#438970'][i],SOFT,.51,7);
        break;
    case 'pingPongTable':
        for(let x of [-42,42])for(let y of [-19,19])g.post(x,y,0,16,1.35,INK,METAL);
        g.box(-48,-24,15,96,48,2.25,CREAM,1);
        g.box(-47,-23,17.24,94,46,.24,'#307a58',.09);
        g.box(-47,0,17.48,94,.78,.11,CREAM,.04);
        for(let y of [-24,24])g.post(0,y,17,8.6,.83,INK);
        for(let i=0;i<6;i++)g.rod([0,-24,18+i*1.36],[0,24,18+i*1.36],.32,CREAM,0,.32,5);
        g.ball(22,11,18,6,5.68,.72,'#dc4741');g.box(26,10,17.5,9,2,.9,DARK,.4);g.ball(-28,9,19,1.6,1.6,1.6,CREAM);
        break;
    case 'kitchenCounter':
        g.box(1,4,0,70,21,22,'#c8b9aa',.65);
        g.box(0,4,22,72,25,3,'#eee2d5',1.45,GLAZE);g.box(0,4.1,24.4,72,3,6.6,CREAM,.74);
        for(let x of [1,24.4,47.8]){
            g.box(x,24,2,22.7,3,19,'#e0cfbd',.82);
            g.box(x+6.3,27,17,10,1.2,1.25,BRASS,.53,METAL);
        }break;
    case 'coffeeMaker':
        g.box(0,-17,0,23,16,2.62,INK,1);
        g.box(.9,-16.3,1,21.2,6.2,20,STEEL,2,METAL);
        g.box(0,-17,13,23,16,9,INK,3,GLAZE);
        g.post(10,-6,10,5,2.18,STEEL,METAL);
        for(let x of [5,10,15])g.ball(x,-1.15,18,1,.36,1,x===10?'#64e1ab':BRASS,LIGHT,8);
        mug(g,10,-5,2.62,CREAM);
        if(effect.startsWith('b'))g.post(10,-5,7.8,3.3,effect[1]==='0'?.31:.51,DARK);
        if(!effect.endsWith('f'))g.post(10,-5,8.44,.1,2.44,CREAM);break;
    case 'toaster':
        g.box(0,-14,0,19,13,11,'#b8d2c7',3.54,GLAZE);
        for(let y of [-11,-6]){
            g.box(2,y,10.75,15,2,.32,INK,.14);
            g.box(3,y+.33,9,13,1.4,6-(parseInt(effect)||0),'#dc9a4c',.66);
            if(effect.endsWith('g'))g.box(3,y+.08,11.08,13,.32,.22,'#ff7a3c',.1,LIGHT);
        }break;
    case 'microwave':
        g.box(0,-19,0,30,19,22,'#b9b8b4',2.2,METAL);
        g.box(1,-2,1,22,2.3,20,INK,1);
        g.box(3,.25,4,17,.36,14,effect&&effect!=='e'?'#ce7640':'#405158',.15,effect&&effect!=='e'?LIGHT:GLAZE);
        g.box(24,-.15,15,5,.54,4,'#215855',.22,LIGHT);
        if(effect==='e')g.box(24.7,.43,16.6,3.6,.22,.86,'#77ffac',.1,LIGHT);
        if(effect[0]==='r')for(let i=0;i<Number(effect[1]);i++)g.box(24.8+1.31*i,.43,15.9,.74,.24,2.15,'#d0ffa0',.15,LIGHT);
        for(let z of [5,11])g.rod([26,0,z],[26,1,z],1.87,STEEL,METAL);
        break;
    case 'fridge':
        g.box(0,38,0,36,29,50,'#a7b3bb',2.22);
        for(let z of [0,32]){g.box(0,65,z,36,3,z?18:31.5,CREAM,1.48);g.box(3,67,z+6,2,2,10,STEEL,.92,METAL)}break;
    case 'waterCooler':
        g.box(-11,22,0,22,18,31,'#e8ebe9',2);
        g.box(-8,39,10,16,1.45,13,STEEL,.71);
        for(let x of [-4,4])g.post(x,40,17,4.15,1.4,x>0?'#71afea':'#c1454a');
        if(effect.startsWith('g'))g.ball(1,38,35+2*Number(effect[1]),1,.7,1.2,'#d8ebff',GLAZE,8);
        if(effect.endsWith('c'))g.post(14,35,0,7,2.6,CREAM,GLAZE,3);
        g.post(0,31,31,3,5,'#56a4d9',GLAZE,8);
        g.post(0,31,34,9,8,'#56a4d9',GLAZE);g.ball(0,31,43,8,8,3.5,'#88c6e6',GLAZE,16);break;
    case 'vendingMachine':
        g.box(0,41,0,45,29,52,'#af3d39',3.3,GLAZE);
        g.box(2,69,13,32,1.5,34,'#27313b',.72);
        for(let i=0;i<3;i++){
            g.box(3,70,14+i*10,30,1,1.25,CREAM,.43,LIGHT);
            for(let j=0;j<5;j++)g.post(6+j*5.8,70,15+i*10,7,2,['#f6bd42','#679ab8','#9bc85f','#e77650'][(i+j)%4],GLAZE,2,10);
        }
        g.box(8,69,4,21,2,6,INK,.88);
        if(Number(effect.at(-1)))g.post(18,72,5+(3-Number(effect.at(-1)))*2,4.5,2,'#f6bd42',GLAZE);g.box(36,69,24,7,2,14,INK,.86);
        g.box(37,71,33,5,.18,3,effect[0]==='L'?'#ffcb51':'#5bc899',.08,LIGHT);break;
    }
}
// Furniture reactions use the same state and quantized animation keys as
// Retro. Keep the original body and vary only the details for that key.
function boardInk(g,state){
    const ink=(x,z,w,h,c)=>g.box(x,38.47,z,w,.15,h,c,.06);
    const blue='#407ab8',green='#398373',red='#bd4e49';
    if(state===1){
        for(const [x,z,c] of [[3,29,blue],[17,29,green],[10,18,red]]){
            ink(x,z,8,.89,c);ink(x,z+4.3,8,.89,c);
            ink(x,z+.89,.88,3.41,c);ink(x+7.12,z+.89,.88,3.41,c);
        }
        ink(11,31.2,6,.75,STEEL);
        for(const x of [6.6,20.6])ink(x,20.25,.8,8.75,STEEL);
        ink(7.4,20.25,2.6,.8,STEEL);ink(18,20.25,2.6,.8,STEEL);
        ink(3,13.6,4.7,4.5,'#ffce5e');
    }else if(state===2){
        for(const [x,z,w] of [[4,31,11],[10,23,13],[5,17,7]])ink(x,z,w,1.4,'#e0e4df');
    }else{
        for(let i=0;i<4;i++){
            ink(3,34-3.76*i,9+i%2*3,1.06,i%2?green:red);
            ink(16+i*2.26,14,1.75,4+i*2.72,blue);
        }
    }
}
function dial(g,f){
    let clock=f.type==='clock',z=clock?1:42,y=clock?3.5:43;
    function disk(r,off,c){g.rod([0,y+off-.65,z],[0,y+off,z],r,c,GLAZE,r,36)}
    if(!clock){
        for(let [x,b] of [[-17,46],[17,46],[0,32]])g.rod([x,b,1],[0,38,26],1.2,STEEL,METAL);
        g.post(0,38,24,20,1.8,STEEL,METAL);
        g.box(-17,39,25,34,4,34,DARK,1.65,WOOD);
        [15,13,11,8,6,3,1.5].forEach((r,i)=>disk(r,.38+i*.34,[INK,'#ac3943',CREAM,INK,CREAM,'#326d59','#b34544'][i]));
        const marks=[[8,6,'#3b94e7'],[-8,-7,'#e45143'],[-5,5],[6,-3],[0,0]];
        for(let i=0;i<Math.min(5,2+(f.state||0));i++){
            const [x,dz,c='#ffb42c']=marks[i],end=[x+.6,y+7,z+dz+1];
            g.rod([x,y+.5,z+dz],end,.37,STEEL,METAL,.37,7);
            g.rod(end,[x+.82,y+9,z+dz+1.4],.6,c,SOFT,1.65,6);
        }
    }else{
        g.rod([0,0,z],[0,y,z],13.6,BRASS,METAL,13.6,40);
        disk(12,.52,CREAM);
        for(let i=0;i<12;i++)g.ball(10.2*Math.sin(i*PI/6),y+.62,z+10.2*Math.cos(i*PI/6),.63,.27,.63,DARK,0,6);
        const match=/^c([0-2]?)@(\d+)$/.exec(f.effect||'');
        const now=match?null:new Date(),minutes=match?Number(match[2]):now.getHours()*60+now.getMinutes();
        if(match&&match[1]!==''){
            const step=Number(match[1]),cy=y+1.92+step*1.32,cz=z-6.82+step*.56;
            g.box(-3.7,y+.56,z-9.22,7.4,.72,5.8,DARK,.66,WOOD);
            g.box(-3.07,y+1.26,z-8.7,6.14,.25,4.76,INK,.24);
            g.ball(0,cy,cz,2.32,2.14,2.31,'#ffbc40',SOFT,12);
            for(let x of [-1,1])g.ball(x,cy+1.86,cz+.46,.36,.28,.38,INK,GLAZE,8);
            g.rod([0,cy+1.86,cz-.43],[0,cy+3.6,cz-.5],.84,'#e96d2f',SOFT,.12,8);
        }
        for(let [t,r] of [[minutes*PI/360,5.5],[minutes*PI/30,8.2]])g.rod([0,y+1,z],[Math.sin(t)*r,y+1,z+Math.cos(t)*r],.55,INK);
        disk(1.18,1.75,'#bb3c48');
    }
}
function wall(g,m,k,lim){
    let cols=k[k.length-1].match(/#[a-f0-9]{6}/ig);
    if(!cols||cols.length<3)return;
    let [c,a,b]=cols,back=k[1]==='back';
    function strip(z,h,color,extra=0){
        if(z<lim)g.box(m.ox,m.oy,z,m.w,m.d+extra,Math.min(lim-z,h),color,0);
    }
    strip(0,4,back?tone(b,.87):b,back?.9:0);
    strip(4,back?16:4,a);
    if(back)strip(20,2,tone(b,1.08),1);
    let start=back?22:8;
    strip(start,lim-start-1.5,c);if(lim>start)strip(lim-1.5,1.5,back?tone(c,.69):tone(c,1.15));
}
function deskItem(g,id){
    if(id==='trophy'){
        g.box(-3,-1,0,6,4,1.2,DARK,.58);
        g.post(0,1,1,3,.76,BRASS,METAL);g.post(0,1,3.8,3.6,1,BRASS,METAL,3.34);
        for(let s of [-1,1])g.ball(s*2.8,1,5.78,1.25,.56,1.35,BRASS,METAL,8);
    }else if(id==='marker'||id==='ruler'){
        g.post(0,0,0,4,2.35,INK);
        for(let i=-1;i<=1;i++)g.rod([i,0,3],[i*2,0,7+i],.52,[BRASS,'#b94445','#5283ce'][i+1]);
    }else if(id==='files'||id==='money'){
        for(let i=0;i<3;i++)g.box(-4,-2,i*1.1,8,5,1.04,id==='money'?'#69a474':[CREAM,'#a6563d','#42506f'][i],.42);
    }else if(['calendar','chart','envelope','plans','checklist'].includes(id)){
        g.box(-4,-1,0,8,2,5.7,id==='plans'?'#467298':CREAM,.5);
        g.box(-4,.86,4.45,8,.3,1.2,id==='calendar'?'#c74841':STEEL,.14);
        for(let i=0;i<3;i++)g.box(-2.82+i*2.2,1,.89,1.22,.31,id==='chart'?1+i:2.55,id==='chart'?'#399472':'#97a4b3',.14);
    }
}
// Use the actual editor drawings' plans: screen heights, dimensions, shelf
// positions and standing keyboard height need to agree with the shared rig.
// ---- What stands on the workstations. A thing on a top reaches a little into it, and no two faces share a plane: the
// graphics card could not tell which one is in front, and they would flicker.
const BOOKS=['#a33f3a','#2f6f9c','#c99a34','#4c8a57','#74509b','#d9cdb8','#b5652f','#37474f'], PAPER='#fbf6ea', GREEN='#5fd07a';
const GEAR={
    pole(g,b){g.box(b.x,b.y,b.z,b.w,b.d,b.h,b.metal,.7,METAL)},
    tower(g,b){
        g.box(b.x,b.y,.3,b.w,b.d,b.h-.6,INK,1.1,GLAZE);
        g.box(b.x+1.5,b.y+b.d-.2,2,1,.5,b.h-5,b.trim,.2,LIGHT);
        for(let i=0;i<4;i++)g.box(b.x+4,b.y+b.d-.2,3+i*2.2,b.w-5.5,.4,.8,STEEL,.1);
    },
    duck(g,b){
        g.ball(b.cx,b.cy,b.z+1.3,2.1,1.6,1.5,'#ffd24a',GLAZE);g.ball(b.cx-.9,b.cy+.5,b.z+3.5,1.25,1.2,1.2,'#ffd24a',GLAZE,10);
        g.rod([b.cx-1.2,b.cy+1.4,b.z+3.4],[b.cx-1.5,b.cy+2.6,b.z+3.3],.55,'#ef8a2b',SOFT,.3,6);
    },
    bull(g,b){
        for(let i of [-1.4,1.4])for(let j of [-.8,.8])g.post(b.cx+i,b.cy+j,b.z-.2,2.2,.45,b.trim,METAL,.6,6);
        g.ball(b.cx,b.cy,b.z+3,2.7,1.7,1.6,b.trim,METAL);g.ball(b.cx-2.6,b.cy,b.z+3.7,1.3,1.1,1.1,b.trim,METAL,8);
        for(let j of [-1,1])g.rod([b.cx-2.7,b.cy+j*.7,b.z+4.4],[b.cx-3.4,b.cy+j*1.9,b.z+5.4],.35,CREAM,GLAZE,.1,5);
    },
    phone(g,b){
        g.box(b.x,b.y,b.z-.2,b.w,b.d,2.4,INK,.9,GLAZE);g.box(b.x+.6,b.y+.7,b.z+1.9,2.6,b.d-1.4,2,'#3a444d',.9);
        g.box(b.x+4.2,b.y+.9,b.z+2.1,5.6,2.2,.35,b.trim,.1,LIGHT);
        for(let i=0;i<9;i++)g.box(b.x+4.3+(i%3)*1.9,b.y+3.7+Math.floor(i/3)*1.3,b.z+2.1,1.3,.8,.4,'#aeb9c0',.1);
    },
    pens(g,b){
        g.post(b.cx,b.cy,b.z-.2,6.2,2.2,INK,GLAZE,2.4);
        ['#e2554a','#3b86c6','#f0b63a'].forEach((c,i)=>g.rod([b.cx,b.cy,b.z+3],[b.cx-1.5+i*1.5,b.cy-.6+i%2,b.z+10],.5,c,GLAZE,.3,6));
    },
    ring(g,b){
        const r=b.w*.42,c=b.z+b.h-r-1;
        g.post(b.cx,b.cy,b.z-.2,1.2,3.2,INK,METAL);g.post(b.cx,b.cy,b.z,c-r-b.z,.62,INK,METAL);
        for(let i=0;i<24;i++){const at=k=>[b.cx+r*Math.sin(k*TAU/24),b.cy,c+r*Math.cos(k*TAU/24)];g.rod(at(i),at(i+1),1,'#fff4df',LIGHT,1,6)}
    },
    cam(g,b){g.box(b.x,b.y,b.z-.3,b.w,b.d,3.4,INK,1);g.rod([b.cx,b.y+b.d-.2,b.z+1.5],[b.cx,b.y+b.d+.8,b.z+1.5],1.1,'#4c6a86',GLAZE)},
    micpost(g,b){g.post(b.cx,b.cy,b.z-.2,1.2,2.4,INK,METAL);g.post(b.cx,b.cy,b.z,b.h,.75,INK,METAL)},
    mic(g,b){
        const x=b.x+3,top=b.z+b.h;
        g.rod([b.x+b.w-1,b.cy,top],[x,b.cy,top-3.4],.7,INK,METAL);g.post(x,b.cy,b.z+1.2,b.h-4.4,1.75,'#2c343c',METAL);
        g.ball(x,b.cy,b.z+1.4,1.9,1.9,1.7,'#59646d',METAL,10);g.post(x,b.cy,b.z+4.6,.9,1.95,b.trim,LIGHT);
    },
    deck(g,b){
        g.box(b.x,b.y,b.z-.2,b.w,b.d,b.h,INK,.9);
        for(let i=0;i<8;i++)g.box(b.x+1.1+(i%4)*2.55,b.y+1.2+Math.floor(i/4)*3,b.z+b.h-.4,2,2.3,.6,['#ff5d8f','#42c6ff','#ffd24a',GREEN][(i*3+(i>>2))%4],.2,LIGHT);
    },
    crt(g,b){
        g.box(b.x+4,b.y,b.z-.2,b.w-8,b.d+2,3,BEIGE,1);
        g.box(b.x+1.5,b.y,b.z+3,b.w-3,b.d,b.h-5,BEIGE,2);
        g.box(b.x+4.4,b.y+b.d-.3,b.z+6.8,b.w-8.8,.7,b.h-12,'#37413f',.4);
        g.box(b.x+5.4,b.y+b.d+.2,b.z+7.8,b.w-10.8,.45,b.h-14,'#283855',.3,DISPLAY);
        g.box(b.x+b.w-6.5,b.y+b.d-.2,b.z+4.3,2,.5,.7,GREEN,.1,LIGHT);
    },
    crtBack(g,b){g.box(b.x+1,b.y,b.z,b.w-2,b.d+1,b.h-2,BEIGE,2.2);for(let i=0;i<4;i++)g.box(b.x+4,b.y-.2,b.z+5+i*2.6,b.w-8,.5,.8,'#a89c80',.1)},
    printer(g,b){g.box(b.x,b.y,b.z-.2,b.w,b.d,b.h,BEIGE,1);g.box(b.x+2,b.y+b.d-.2,b.z+1.6,b.w-4,.4,1.5,'#57514a',.1)},
    paper(g,b){g.rod([b.x,b.cy,b.z+.2],[b.x+b.w,b.cy,b.z+.2],.8,INK,0,.8,8);g.box(b.x+.6,b.cy-.3,b.z,b.w-1.2,.35,b.h-1,PAPER,.1)},
    floppies(g,b){['#3a4d74','#8b3f3c','#3f6d4f'].forEach((c,i)=>g.box(b.x+i*.4,b.y+(i%2)*.5,b.z-.1+i,b.w-1,b.d-1,.85,c,.2))},
    cube(g,b){
        g.box(b.x,b.y,b.z-.1,4,4,4.1,INK,.3);
        for(let i=0;i<4;i++){
            const u=.35+(i%2)*1.75,v=.35+(i>>1)*1.75,c=['#e2554a','#ffd24a','#3b86c6',GREEN];
            g.box(b.x+u,b.y+v,b.z+3.9,1.5,1.5,.25,c[i],.1);g.box(b.x+u,b.y+3.9,b.z+v,1.5,.25,1.5,c[(i+1)%4],.1);g.box(b.x-.15,b.y+u,b.z+v,.25,1.5,1.5,c[(i+2)%4],.1);
        }
    },
    pegboard(g,b){
        g.box(b.x,b.y,b.z-.2,b.w,b.d-1,b.h,'#d2a873',.6,WOOD);
        const f=b.y+b.d-1.2,t=(x,z,w,h,c,m)=>g.box(b.x+x,f,b.z+z,w,1.1,h,c,.3,m);
        t(3,20,1.4,9,'#b5652f');t(1.4,28,4.6,2.6,STEEL,METAL);t(8.6,18,1.3,11,'#d8443c');t(12,20,1.3,9,'#3b86c6');t(15.4,19,1.3,10,'#f0b63a');
        t(18.8,17,2.4,6,STEEL,METAL);t(18.2,22.6,3.6,5.4,STEEL,METAL);t(2,13.6,20,1,'#8a6440',WOOD);
        ['#d8443c','#f0b63a','#3b86c6',GREEN,CREAM].forEach((c,i)=>t(2.6+i*3.9,14.5,2.8,2.8,c));
    },
    station(g,b){g.box(b.x,b.y,b.z-.2,b.w,b.d,b.h,INK,.8);g.box(b.x+1.4,b.y+b.d-.2,b.z+1.3,4.6,.4,1.6,'#ff6a5a',.1,LIGHT)},
    iron(g,b){g.post(b.cx,b.cy,b.z-.3,1.4,1.3,STEEL,METAL);g.rod([b.cx,b.cy,b.z+.4],[b.cx+1.2,b.cy-1.4,b.z+4.6],.62,'#2f80c2',SOFT,.8,7);g.rod([b.cx+1.2,b.cy-1.4,b.z+4.4],[b.cx+2,b.cy-2.4,b.z+7.4],.3,BRASS,METAL,.12,6)},
    hands(g,b){
        g.box(b.x,b.y,b.z-.2,b.w,b.d,1.2,INK,.5);
        for(let s of [-1,1]){g.rod([b.cx,b.cy,b.z+.8],[b.cx+s*2.8,b.cy,b.z+5.4],.4,STEEL,METAL,.4,6);g.ball(b.cx+s*2.8,b.cy,b.z+5.6,.8,.8,.8,BRASS,METAL,7)}
        g.rod([b.cx,b.cy,b.z+.8],[b.cx,b.cy,b.z+6.4],.35,STEEL,METAL,.35,6);g.rod([b.cx,b.cy-.3,b.z+7.8],[b.cx,b.cy+.3,b.z+7.8],1.8,'#cfeaf0',GLAZE,1.8,14);
    },
    drawers(g,b){
        g.box(b.x,b.y,b.z-.2,b.w,b.d,b.h,'#efbb38',.7);
        for(let i=0;i<12;i++){const x=b.x+.9+(i%3)*3.85,z=b.z+.9+Math.floor(i/3)*3.2;g.box(x,b.y+b.d-.3,z,3.4,.7,2.7,i%4===1?'#e2554a':PAPER,.2);g.box(x+1.2,b.y+b.d+.3,z+1.1,1,.4,.5,STEEL,.1)}
    },
    bin(g,b,c){g.box(b.x,b.y,b.z,b.w,b.d,b.h-.4,c,.9);g.box(b.x+1.2,b.y+1.2,b.z+b.h-.8,b.w-2.4,b.d-2.4,.7,tone(c,.55),.3);g.box(b.cx-2,b.y+b.d-.2,b.z+3.2,4,.6,1.2,PAPER,.2)},
    binL(g,b){GEAR.bin(g,b,'#efbb38')}, binR(g,b){GEAR.bin(g,b,'#3b86c6')},
    catbed(g,b){g.box(b.x,b.y,b.z-.2,b.w,b.d,2.6,'#b49ad6',2.6,SOFT);g.box(b.x+1.7,b.y+1.7,b.z+1.4,b.w-3.4,b.d-3.4,1.4,'#e7dcf5',2,SOFT)},
    cat(g,b){
        const c='#e8994a',d='#c97a30',z=b.z-.4;
        g.ball(b.cx+1,b.cy,z+1.7,4.4,3,2.4,c,SOFT,14);g.ball(b.cx-3.5,b.cy+1.3,z+2.4,2.2,2.1,1.9,c,SOFT,12);
        for(let s of [-1,1])g.post(b.cx-3.5+s*1.2,b.cy+1.2,z+3.6,1.7,.85,d,SOFT,.08,6);
        g.rod([b.cx+5,b.cy+.6,z+1],[b.cx+3,b.cy+3.4,z+.9],.75,d,SOFT,.75,7);g.rod([b.cx+3,b.cy+3.4,z+.9],[b.cx-.8,b.cy+3.7,z+.9],.75,c,SOFT,.5,7);
        for(let i=0;i<3;i++)g.ball(b.cx-.6+i*1.7,b.cy,z+3.7-i*.12,.4,1.7,.55,d,SOFT,7);
    },
    pad(g,b){
        g.box(b.x,b.y,.2,b.w,b.d,b.h+.6,INK,1.4);g.box(b.x+3.4,b.y+1.6,1.6,b.w-6.8,b.d-3.2,b.h-.2,'#2d363f',.7);
        for(let i=0;i<8;i++)g.box(b.x+4.4,b.y+3.6+i*4,b.h+1.2,b.w-8.8,.5,.3,'#46525d',.1);
        for(let x of [b.x+1.1,b.x+b.w-2.3])g.box(x,b.y+2,b.h+.6,1.2,b.d-4,.5,b.trim,.2,LIGHT);
    },
    cabinet(g,b){
        g.box(b.x,b.y,0,b.w,b.d,b.h+.4,b.body,1,WOOD);
        for(let row=0;row<2;row++){
            const z=2+row*11.6;g.box(b.x+2,b.y-.25,z,b.w-4,.5,10.6,tone(b.body,.55),.2,WOOD);g.box(b.x+1.4,b.y-1.1,z-.8,b.w-2.8,1.4,1,b.light,.2,WOOD);
            for(let i=0,x=b.x+2.8;x<b.x+b.w-5;i++){const w=2+(i*7+row*3)%3*.7;g.box(x,b.y-.95,z+.3,w-.25,1.1,6.6+(i*5+row)%4*.8,BOOKS[(i*3+row*2)%8],.2);x+=w}
        }
    },
    rail(g,b){g.rod([b.x,b.cy,b.z+4],[b.x+b.w,b.cy,b.z+4],1,BRASS,METAL);for(let x of [b.x+3,b.x+b.w-3])g.post(x,b.cy,0,4,.8,BRASS,METAL)},
    globe(g,b){
        const c=b.z+10,r=5.2;
        g.post(b.cx,b.cy,b.z-.2,1.2,3.4,BRASS,METAL,3);g.post(b.cx,b.cy,b.z+.8,c-r-b.z,.8,BRASS,METAL);g.ball(b.cx,b.cy,c,r,r,r,'#3d7f93',GLAZE,20);
        [[.6,.7,.35],[-.7,.55,.45],[-.2,.8,-.55],[.8,-.5,.2],[-.75,-.6,-.1],[.1,-.85,.5]].forEach((v,i)=>{const n=unit(v),k=r-1.25;g.ball(b.cx+n[0]*k,b.cy+n[1]*k,c+n[2]*k,1.95,1.95,1.6+i%2*.3,i%2?'#d9b56a':'#6fa35b',GLAZE,9)});
        for(let i=0;i<14;i++){const at=k=>[b.cx+(r+.9)*Math.sin(k*PI/14),b.cy,c-(r+.9)*Math.cos(k*PI/14)];g.rod(at(i),at(i+1),.42,BRASS,METAL,.42,6)}
    },
    decanter(g,b){
        g.box(b.cx-6,b.cy-3,b.z-.2,12,7,.7,BRASS,1.6,METAL);
        g.post(b.cx-2,b.cy,b.z+.3,5.2,2.5,'#b9671d',GLAZE,2.1);g.post(b.cx-2,b.cy,b.z+5.3,3,1,'#eadcc0',GLAZE);g.ball(b.cx-2,b.cy,b.z+9.2,1.3,1.3,1.4,'#eadcc0',GLAZE,9);
        for(let [x,y] of [[2.4,2],[3.6,-1]]){g.post(b.cx+x,b.cy+y,b.z+.3,1.5,1.2,'#c98235',GLAZE);g.post(b.cx+x,b.cy+y,b.z+1.7,1.9,1.25,'#e6eff0',GLAZE,1.35)}
    },
    orchid(g,b){
        g.post(b.cx,b.cy,b.z-.2,6,2.5,PAPER,GLAZE,3.1);for(let s of [-1,1])g.ball(b.cx+s*2.8,b.cy,b.z+6.6,3.4,1.2,.7,'#4a8a4d',SOFT,8,s*.35);
        const at=t=>[b.cx+5.5*t*t,b.cy+1.2*t,b.z+6+13*Math.sin(t*1.9)];for(let i=0;i<8;i++)g.rod(at(i/8),at((i+1)/8),.34,'#5c8f4c',SOFT,.3,5);
        for(let i=0;i<4;i++){const p=at(.58+i*.14);g.ball(p[0],p[1]+.9,p[2],1.7,.7,1.5,i%2?'#f3d6e6':'#fff7fb',SOFT,8);g.ball(p[0],p[1]+1.6,p[2],.5,.4,.5,'#d2589a',SOFT,6)}
    },
    bonsai(g,b){
        g.box(b.cx-5,b.cy-3,b.z-.2,10,6.4,2.6,'#5d6f78',1,GLAZE);g.box(b.cx-4.2,b.cy-2.2,b.z+2,8.4,4.8,.8,'#4b382b',.5);
        g.rod([b.cx,b.cy,b.z+2],[b.cx+1.6,b.cy,b.z+8],1.25,'#7a5236',WOOD,.9,8);g.rod([b.cx+1.6,b.cy,b.z+8],[b.cx-1.4,b.cy,b.z+13],.9,'#7a5236',WOOD,.6,8);g.rod([b.cx+1.4,b.cy,b.z+8],[b.cx+5,b.cy+.6,b.z+10.5],.6,'#7a5236',WOOD,.4,7);
        for(let [x,y,z,r] of [[-2,0,15,4.8],[5.4,.6,11.8,3.3],[-4.6,.8,11,2.9],[1.2,-.4,17.6,3.3]])g.ball(b.cx+x,b.cy+y,b.z+z,r,r*.85,r*.6,z>14?'#5c9d4c':'#4a8a45',SOFT,12);
    },
    sculpture(g,b){[[3.6,2.5,2.3],[2.7,2,6.4],[1.8,1.5,9.7]].forEach(([r,h,z],i)=>g.ball(b.cx+(i===1?.5:0),b.cy,b.z+z,r,r*.8,h,['#8d979d','#b4bcc0','#d5dadd'][i],GLAZE,14))},
    teapot(g,b){
        const c='#5a4636';g.ball(b.cx,b.cy,b.z+2.7,3.3,3,2.8,c,GLAZE,16);g.post(b.cx,b.cy,b.z+5,.8,1.5,tone(c,1.2),GLAZE,1.2);g.ball(b.cx,b.cy,b.z+6.3,.6,.6,.6,BRASS,METAL,7);
        g.rod([b.cx+2.4,b.cy,b.z+2.6],[b.cx+5,b.cy,b.z+4.8],.85,c,GLAZE,.45,8);
        for(let i=0;i<6;i++){const at=k=>[b.cx-2.6-2*Math.sin(k*PI/6),b.cy,b.z+3+1.9*Math.cos(k*PI/6)];g.rod(at(i),at(i+1),.4,c,GLAZE,.4,6)}
        g.post(b.cx+7,b.cy+4,b.z-.2,2.3,1.2,PAPER,GLAZE,1.6);
    },
    tray(g,b){
        g.box(b.x,b.y,b.z-.2,b.w,b.d,b.h-.4,'#8a6440',.8,WOOD);g.box(b.x+1.4,b.y+1.4,b.z+.6,b.w-2.8,b.d-2.8,b.h-.8,'#f0e5cd',.4);
        for(let i=0;i<5;i++)g.box(b.x+3,b.y+3+i*2.7,b.z+b.h-.4,b.w-6,.5,.35,'#cdbd98',.1);
        for(let [x,y,r] of [[8,6,2.3],[12,9,1.5],[22,11,1.8]])g.ball(b.x+x,b.y+y,b.z+b.h+.2,r,r*.8,r*.7,'#83888a',SOFT,10);
    },
    incense(g,b){g.post(b.cx,b.cy,b.z+1.2,1.6,1.3,'#5d6f78',GLAZE,1);g.rod([b.cx,b.cy,b.z+2],[b.cx+1.4,b.cy,b.z+b.h-.5],.25,'#7a5236',0,.25,5);g.ball(b.cx+1.4,b.cy,b.z+b.h-.4,.42,.42,.5,'#ff8a4a',LIGHT,6)},
    bridge(g,b){
        const n=16,s=b.w/n;
        g.box(b.x,b.y,b.z-.2,b.w,b.d,b.h,INK,1);g.box(b.x,b.y+b.d-1,b.z-.2,b.w,17,2.6,'#1d232a',1);
        for(let i=0;i<n;i++){
            const x=b.x+s*(i+.5),f=b.y+b.d;
            for(let k=0;k<5;k++)g.box(x-1.1,f-.2,b.z+2.8+k*1.15,2.2,.4,.8,k<1+(i*7)%5?(k>3?'#ff6a5a':k>2?'#ffc24a':GREEN):'#2c353d',.1,k<1+(i*7)%5?LIGHT:0);
            g.post(x,f+2,b.z+2.2,1.1,.85,['#e2554a','#3b86c6','#f0b63a',CREAM][i%4],GLAZE,.7,8);
            g.box(x-.3,f+4.4,b.z+2.3,.6,9.6,.25,'#05080b',.1);g.box(x-1.1,f+5+(i*5)%7,b.z+2.4,2.2,1.8,1.1,i%5===2?'#e2554a':PAPER,.3);
        }
    },
    board(g,b){
        const x=b.x+2,y=b.y+5.4,z=b.z+b.h-.2,w=b.w-4,d=b.d-7.4,l=(u,v,a,c)=>g.box(x+u,y+v,z+.2,a,c,.25,'#e8f2ff',.05);
        g.box(b.x,b.y,b.z-.2,b.w,b.d,b.h,PAPER,.9);g.box(x,y,z,w,d,.4,'#2f6fc4',.1);
        l(2,2,w-4,.5);l(2,d-2.5,w-4,.5);l(2,2,.5,d-4);l(w-2.5,2,.5,d-4);l(13,2,.5,6);l(13,7.6,8,.5);l(24,5.4,.5,d-8);
    },
    riser(g,b){g.box(b.x,b.y,b.z-.2,b.w,b.d,b.h+.1,b.variant==='architect'?PAPER:INK,.8);if(b.variant!=='architect')g.box(b.x+1,b.y+b.d-.2,b.z+.7,b.w-2,.4,.6,b.trim,.1,LIGHT)},
    model(g,b){
        g.box(b.cx-6,b.cy-4,b.z-.2,12,8,1.1,OAK,.4,WOOD);
        for(let [x,y,w,h] of [[-4.6,-2.4,4,9.4],[.4,-2.6,4.2,6],[-1,1.4,5.6,3.2]]){g.box(b.cx+x,b.cy+y,b.z+.7,w,w>5?2.4:3.6,h,PAPER,.3);for(let k=1;k<h/2-.4;k++)g.box(b.cx+x+.5,b.cy+y+(w>5?2.3:3.5),b.z+k*2,w-1,.25,.8,'#8fb7d8',.05,GLAZE)}
    },
    rolls(g,b){g.post(b.cx,b.cy,b.z-.2,7,2.6,'#7a8a94',GLAZE,2.9);[[-.9,0,14],[.9,.6,12.4],[.1,-1.1,15]].forEach(([x,y,h],i)=>g.rod([b.cx+x,b.cy+y,b.z+2],[b.cx+x*2,b.cy+y*2,b.z+h],1,i===1?'#7fa9dc':PAPER,SOFT,1,9))},
    scope(g,b){
        if(b.variant==='maker'){
            g.box(b.x,b.y,b.z-.2,b.w,b.d,b.h,'#dfe3df',1.1);g.box(b.x+1.2,b.y+b.d-.2,b.z+2.2,8.4,.5,5.8,'#12351f',.3);
            for(let i=0;i<7;i++)g.box(b.x+1.9+i,b.y+b.d+.2,b.z+4.7+1.7*Math.sin(i*1.05),1.05,.25,.7,'#6bf09a',.1,LIGHT);
            for(let i=0;i<4;i++)g.rod([b.x+11.4+(i%2)*2.6,b.y+b.d-.2,b.z+3.4+(i>>1)*3],[b.x+11.4+(i%2)*2.6,b.y+b.d+.7,b.z+3.4+(i>>1)*3],.85,i?STEEL:'#e2554a',METAL,.7,9);
        }else{
            for(let i=0;i<3;i++)g.rod([b.cx+4*Math.sin(i*TAU/3+.4),b.cy+3*Math.cos(i*TAU/3+.4),b.z-.2],[b.cx,b.cy,b.z+9.6],.5,'#7a5236',WOOD,.5,6);
            g.rod([b.cx+6,b.cy-1.4,b.z+7.4],[b.cx-1,b.cy+.2,b.z+11],1.15,BRASS,METAL,1.4,12);g.rod([b.cx-1,b.cy+.2,b.z+11],[b.cx-7,b.cy+1.6,b.z+14],1.7,BRASS,METAL,1.9,12);
            g.rod([b.cx-6.9,b.cy+1.58,b.z+13.95],[b.cx-7.6,b.cy+1.74,b.z+14.3],1.6,'#9fd0e6',GLAZE,1.5,12);
        }
    },
    clock(g,b){
        const r=b.h*.38,c=b.z+b.h-r,y=b.cy;
        g.box(b.cx-r*.8,y-1.4,b.z-.2,r*1.6,3,1.5,BRASS,.5,METAL);g.post(b.cx,y,b.z+1,c-r-b.z,.9,BRASS,METAL);
        g.rod([b.cx,y-1,c],[b.cx,y+1,c],r,BRASS,METAL,r,24);g.rod([b.cx,y+.8,c],[b.cx,y+1.3,c],r*.8,PAPER,GLAZE,r*.8,24);
        for(let [a,l] of [[.9,.42],[-.7,.62]])g.rod([b.cx,y+1.5,c],[b.cx+Math.sin(a)*r*l,y+1.5,c+Math.cos(a)*r*l],.28,INK,0,.2,5);
    },
    headset(g,b){
        const c=b.z+10.4;
        g.post(b.cx,b.cy,b.z-.2,1,3.4,INK,METAL);g.post(b.cx,b.cy,b.z,c+3.4-b.z,.75,INK,METAL);g.post(b.cx,b.cy,b.z+.6,.5,2.4,b.trim,LIGHT);
        for(let i=0;i<10;i++){const at=k=>[b.cx-4.6*Math.cos(k*PI/10),b.cy,c+4.4*Math.sin(k*PI/10)];g.rod(at(i),at(i+1),.8,'#e9edf0',SOFT,.8,7)}
        for(let s of [-1,1]){g.ball(b.cx+s*4.4,b.cy,c-1.2,1.5,2.4,2.8,'#e9edf0',SOFT,10);g.ball(b.cx+s*5.5,b.cy,c-1.2,.8,1.4,1.7,b.trim,LIGHT,8)}
    },
    bottle(g,b){
        if(b.variant!=='captain'){g.post(b.cx,b.cy,b.z-.2,b.h-3,1.8,'#53b4e6',GLAZE,1.9);g.post(b.cx,b.cy,b.z+b.h-3.4,1,1.5,PAPER,GLAZE,1.1);g.post(b.cx,b.cy,b.z+b.h-2.5,1.8,1.05,'#2c6f9c',GLAZE);return}
        for(let x of [-2.6,2.6])g.box(b.cx+x-.6,b.cy-1.8,b.z-.2,1.2,4,1.9,'#7a5236',.3,WOOD);
        g.rod([b.cx-4.6,b.cy,b.z+3.6],[b.cx+4,b.cy,b.z+3.6],2.3,'#bfe4dc',GLAZE,2.3,14);g.rod([b.cx+3.9,b.cy,b.z+3.6],[b.cx+7,b.cy,b.z+3.6],1.1,'#bfe4dc',GLAZE,.9,10);g.rod([b.cx+6.8,b.cy,b.z+3.6],[b.cx+8,b.cy,b.z+3.6],.75,'#b98555',0,.75,8);
    },
    rack(g,b){
        g.box(b.x,b.y,0,b.w,b.d,b.h,INK,1.2,GLAZE);
        for(let i=0;i<8;i++){
            const z=3+i*6.6,f=b.y+b.d;g.box(b.x+1.4,f-.4,z,b.w-2.8,1,5.6,'#2a333c',.4,METAL);
            for(let k=0;k<4;k++)g.box(b.x+3+k*2,f+.4,z+2.3,1.1,.4,1.1,k<1+(i*5)%4?[GREEN,b.trim,'#ffc24a',GREEN][(i+k)%4]:'#111820',.1,k<1+(i*5)%4?LIGHT:0);
            for(let k=0;k<3;k++)g.box(b.x+12.4,f+.4,z+1.1+k*1.4,6.6,.35,.6,'#111820',.1);
        }
    },
    beacon(g,b){g.post(b.cx,b.cy,b.z-.3,1.2,2,INK,METAL);[GREEN,'#ffc24a','#ff5a4f'].forEach((c,i)=>g.post(b.cx,b.cy,b.z+.8+i*2.5,2.3,1.6-i*.04,c,LIGHT))},
    plinth(g,b){
        g.box(b.x,b.y,0,b.w,b.d,b.h+.4,INK,1.4,GLAZE);
        for(let i=0;i<9;i++)for(let y of [b.y-.2,b.y+b.d-.2])g.box(b.x+4+i*7.8,y,4+(i%2)*3,1,.4,b.h-10-(i%2)*4,b.trim,.2,LIGHT);
    }
};
// The mat under the keyboard of some desks: [colour, edge] (edge 0: lit in the desk's accent).
const MATS={executive:['#7b2b2b',BRASS],'exec-standing':['#7b2b2b',BRASS],gamer:['#171b21',0],gaming:['#171b21',0],dataops:['#131920',0],streamer:['#171b21',0],maker:['#2d9384','#a5e6da']};
// The lit map in the top of the War Table.
function battleMap(g,x,y,w,d,z,c){
    for(let u=6;u<w-4;u+=12)g.box(x+u,y+2.4,z-.1,.4,d-4.8,.25,c,0,LIGHT);
    for(let v=5;v<d-3;v+=10)g.box(x+2.4,y+v,z-.1,w-4.8,.4,.25,c,0,LIGHT);
    for(let [u,v,a,b] of [[9,8,20,9],[60,6,22,8],[40,24,26,10]])g.box(x+u,y+v,z-.1,a,b,.36,'#14606f',1.4);
    hoop(g,x+76,y+26,z+.3,8,8,.35,c,LIGHT,28);hoop(g,x+76,y+26,z+.3,4,4,.3,c,LIGHT,20);
    for(let [u,v,k] of [[16,12,'#ff5a4f'],[24,30,PAPER],[52,28,'#ff5a4f'],[70,10,PAPER],[78,24,'#ffc24a']])g.post(x+u,y+v,z,1.9,1.1,k,LIGHT,.3,8);
}
function workstation(g,f){
    const def=(window.VO_FURNITURE_VARIANTS||[]).find(d=>d.type===f.type&&d.id===f.variant);
    if(!def||!def.manifest.projection)return;
    const parts=def.manifest.projection.parts,p=f.colors||{},top=parts.find(b=>b.name==='top');
    const body=p.body||DARK,light=p.top||OAK,trim=p.accent||BRASS,metal=p.metalDk||STEEL,tube=C.rgb(metal).reduce((a,b)=>a+b)>495?metal:STEEL;
    const z0=top.z+top.h;
    for(let part of parts){
        let [x,y,w,d]=part.plan,z=part.z,h=part.h,cx=x+w/2,cy=y+d/2;
        const make=GEAR[part.name];
        if(make){make(g,{x,y,z,w,d,h,cx,cy,trim,metal,body,light,variant:f.variant});continue}
        switch(part.name){
        case 'top':
            g.box(x,y,z,w,d,h-.82,body,2,WOOD);
            g.box(x-.2,y-.2,z+h-1.8,w+.4,d+.4,1.8,f.variant==='glass'?'#cdebf1':light,2.3,f.variant==='glass'?GLAZE:WOOD);
            g.box(x+1,y+d-.26,z+.72,w-2,.38,.53,trim,.15,/gaming|gamer|streamer|trader|command/.test(f.variant)?LIGHT:METAL);
            if(f.variant==='war-table')battleMap(g,x,y,w,d,z0,trim);
            break;
        case 'front':case 'legs':
            for(let side of [x+3,x+w-3]){
                if(part.name==='front')g.box(side-2,y,0,4,d,h+.4,body,1,WOOD);
                else if(def.seat!=='sit'){
                    g.box(side-2.5,y,0,5,d,2,metal,.79,METAL);g.post(side,cy,0,h+.4,2.4,metal,METAL);
                }else for(let j of [y+2.4,y+d-2.4])g.post(side,j,0,h+.6,1.54,metal,METAL,2.1,8);
            }break;
        case 'cols':case 'keyboard':case 'chair':case 'hood':break;
        case 'lamp':
            g.post(cx,cy,z-.2,1.2,4,metal);g.post(cx,cy,z,h-4,.66,BRASS,METAL);
            g.post(cx,cy,z+h-7,7,5.36,'#ffcf85',LIGHT,3.1);break;
        case 'plant':plant(g,cx,cy,z-.2,Math.min(1,h/25),false);break;
        case 'spkL':case 'spkR':case 'speakerL':case 'speakerR':
            g.box(x,y,z-.2,w,d,h+.2,INK,1.35);
            for(let b of [.28,.73])g.rod([cx,y+d-.1,z+h*b],[cx,y+d+.4,z+h*b],w*.32,metal,METAL);
            break;
        default:
            g.box(x,y,z>=z0?z-.2:z,w,d,z<z0&&z+h>=top.z?h+.4:h,z>=z0?metal:body,1,z>=z0?GLAZE:WOOD);
            if(/ped/.test(part.name))for(let i=0;i<3;i++){
                g.box(x+.32,y+d-.6,z+.3+i*h/3,w-.64,1,h/3-.4,p.face||body,.47,WOOD);
                g.box(cx-w*.15,y+d+.3,z+i*h/3+h/6,w*.3,.6,.78,trim,.23,METAL);
            }
        }
    }
    // The screens: on their foot where a top is right below, else on an arm; a desk with a pole in the middle carries them on
    // two bars.
    const spine=parts.find(b=>b.name==='pole'),bars={};
    if(f.variant!=='retro')for(let sc of def.screens||[]){
        let [x,y,w]=sc.plan,cx=x+w/2,on=z0;
        for(let b of parts)if(b.z>=z0&&b.z+b.h<=sc.z&&b.name!=='pole'&&cx>=b.plan[0]&&cx<=b.plan[0]+b.plan[2]&&y>=b.plan[1]&&y<=b.plan[1]+b.plan[3])on=Math.max(on,b.z+b.h);
        screen(g,cx,y,sc.z,w,sc.h,trim);
        if(spine){
            const at=spine.plan[1]+spine.plan[3]+.4,m=sc.z+sc.h/2,b=bars[m]||(bars[m]={a:cx,b:cx,y:at});
            b.a=Math.min(b.a,cx);b.b=Math.max(b.b,cx);plate(g,cx,y,sc.z,sc.h,tube,at);
        }else if(sc.z-on<=4)stand(g,cx,y,on,sc.z,w,sc.h,tube);
        else pole(g,cx,y,z0,sc.z,sc.h,tube,Math.max(y-5.4,top.plan[1]-1));
    }
    for(let m in bars)g.box(bars[m].a-3,bars[m].y-.9,m-1.1,bars[m].b-bars[m].a+6,1.8,2.2,tube,.6,METAL);
    let key=parts.find(p=>p.name==='keyboard'),[x,y,w,d]=key?key.plan:[-14,22,28,8],k0=z0;
    const mat=MATS[f.variant];
    if(mat){
        g.box(x-3,y-1.6,z0-.2,w+15,d+3.2,.5,mat[1]||trim,1.4,mat[1]?SOFT:LIGHT);g.box(x-2.3,y-.9,z0-.1,w+13.6,d+1.8,.55,mat[0],1.1,SOFT);k0=z0+.4;
    }
    g.box(x,y,k0-.1,w,d,1.18,INK,.94);
    for(let i=0;i<4;i++)for(let j=0;j<10;j++)g.box(x+.32+j*w/10,y+.24+i*d/4,k0+1.02,w/10-.5,d/4-.43,.48,!j?trim:STEEL,.13);
    g.ball(x+w+4,y+4,k0+1,2.43,3.5,1.36,metal,GLAZE);
}
function pet(g,f,k){
    const [,sp,pose,frame,blink]=k,p=f.palette,asleep=pose==='sleep',stride=pose==='walk'?Math.sin(frame*PI/2)*2:0;
    let z=asleep?4.6:pose==='trick'?10:8,headZ=z+(asleep||pose==='eat'?1:5);
    let shell=sp==='turtle',lob=sp==='lobster',duck=sp==='duck';
    if(shell){z=5;headZ=4.8}
    g.ball(0,0,z,shell?8:5.82,10,shell?5.8:5,p.B,SOFT,14);
    if(!lob)g.ball(0,9,headZ,shell?3.8:6.6,5,5.4,p.H,SOFT,14);
    else g.ball(0,8,z+1,5.75,5,4.1,p.B);
    for(let s of [-1,1]){
        if(lob){
            for(let i=0;i<4;i++)g.rod([s*4,4-i*3,7],[s*9,5-i*3+stride*s,.4],.91,p.S);
            g.rod([4*s,4,8],[10*s,10,6],1.74,p.S);g.ball(10*s,12,6,3.72,5.26,2.74,p.B);
            g.rod([s*3,9,9],[s*8,19,15],.36,p.A);
            g.ball(2*s,-10,7,3,5,1.7,p.H);
        }else{
            if(!shell&&!duck){
                let ear=sp==='bunny'?10:5;
                g.rod([4*s,8,headZ+3],[s*5,8,headZ+ear],2.48,p.B,SOFT,sp==='pug'?2.2:.66);
                g.ball(s*2,13,headZ-1.63,2.29,1.6,1.7,p.W);
                g.ball(0,14.5,headZ-.7,.83,.53,.7,INK);
                g.rod([0,-7,z],[s*.2,-14,z+(sp==='bunny'?0:5)],1.75,p.H,SOFT,1.3);
            }else if(duck){
                g.ball(s*5.2,0,z,1.8,6,3.1,p.H);g.ball(0,14,headZ-2,3,3,1,p.O);
            }
            for(let j of [-1,1]){
                if(duck&&j===-1)continue;
                let x=s*(shell?6:3.7),y=duck?0:j*5;
                g.rod([x,y,z],[x,y+s*j*stride,1.4],1.68,duck?p.O:p.B,SOFT);
                g.ball(x,y+stride*s*j+.75,1.4,2.04,2.78,1.47,duck?p.O:p.W);
            }
        }
        g.ball(2.58*s,13.32,lob?9.47:headZ+.7,.87,.68,asleep||blink==='1'?.18:1.12,p.K||INK,GLAZE,8);
    }
}
// Smooth enamel plaque with typeset lettering, not a box per font pixel.
function sign(g,m,k,max3){
    let wall=k.at(-1)==='w',branch=k[1]==='branchSign';
    const name=k.slice(8,branch?-2:-3).join('|')||k[6],color=k.at(branch?-2:-3);
    let w=m.w-2,h=wall?m.n-2:m.d-2,x=m.ox+1,y=wall?m.oz+1:m.oy+1;
    if(wall)g.box(x,0,y,w,3,h,INK,1.39);
    else g.box(x,y,0,w,h,1,INK,.43);
    let canvas=document.createElement('canvas');
    canvas.width=Math.min(max3||256,1024,Math.ceil(w*5));canvas.height=Math.ceil(h*5);
    let ctx=canvas.getContext('2d');
    ctx.fillStyle='#23313b';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.font='650 '+h*2.84+'px Inter, sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.fillStyle=color||CREAM;
    ctx.fillText(name,canvas.width/2,canvas.height*.52,canvas.width*.9);
    g.label=canvas;
    let base=g.p.length/4;
    for(let [u,v] of [[0,0],[1,0],[1,1],[0,1]]){
        g.surface([u*255,v*255,0],8);
        if(wall)g.vertex(x+1+u*(w-2),3.04,y+1+(1-v)*(h-2),0,1,0);
        else g.vertex(x+1+u*(w-2),y+1+v*(h-2),1.04,0,0,1);
    }
    g.i.push(base,base+1,base+2,base,base+2,base+3);
}
function carry(g,props,[a,b],poses){
    for(let prop of props){
        let [x,y,z]=prop.hand==='both'?a.map((v,i)=>(v+b[i])/2):prop.hand===1?b:a;
        const t=prop.name,hand=prop.hand===1?1:0;
        // Sip from the rim, with the hand on the handle rather than in the cup.
        if(prop.hand!=='both'&&(poses[hand]==='drink'||poses[hand]==='drinkLow')){
            const side=hand===0?1:-1;
            if(t==='mug'||t==='coffee'){mug(g,x-4*side,y,z-2,CREAM,side);continue}
            if(t==='water')x-=3.1*side;
            else if(t==='food'||t==='snack')x-=2.7*side;
        }else y+=2.15;
        const lines=(rows,color)=>rows.forEach(([l,w,h,tall=.7])=>g.box(x+l,y+1.25,z+h,w,.25,tall,color,.08));
        switch(t){
        case 'mug': case 'coffee': mug(g,x,y,z-2,CREAM);break;
        case 'water': g.post(x,y,z-2,6.4,2,'#cfe8f8',GLAZE,2.5);g.post(x,y,z-1.8,4.4,2.12,'#4aa3e0',GLAZE,2.4);break;
        case 'phone': case 'remote':
            // the screen looks at the one who holds it
            g.box(x-1.8,y,z-2,3.6,1,6.6,INK,.47);g.box(x-1.5,y-.2,z-1,3,.26,5.2,t==='phone'?'#4fc3f7':'#546e7a',t==='phone'?LIGHT:SOFT);
            if(t==='remote')g.ball(x,y-.3,z+3.4,.7,.4,.7,JEWEL,LIGHT,8);
            break;
        case 'tablet': g.box(x-4,y,z-2.4,8,1,10.6,INK,.6);g.box(x-3.3,y+.9,z-1.5,6.6,.25,8.8,'#4fc3f7',LIGHT);lines([[-2.3,4.6,4.9],[-2.3,3.4,3.2],[-2.3,4,1.5]],'#e1f5fe');break;
        case 'paddleR': case 'paddleB': g.post(x,y,z,6,.78,DARK);g.rod([x,y,z+7],[x,y+1,z+7],4,t==='paddleR'?'#e53935':'#1e88e5',0,4,18);break;
        case 'balloon': g.post(x,y,z,16,.24,CREAM);g.ball(x,y,z+18.4,4.6,4.6,5.6,JEWEL,GLAZE);g.rod([x,y,z+12.2],[x,y,z+13.2],.95,JEWEL,GLAZE,.3,8);break;
        case 'flag':
            g.post(x,y,z-2,16,.6,DARK);g.ball(x,y,z+14.2,.95,.95,.95,GOLD,METAL,8);
            for(let i=0;i<4;i++)g.box(x+.4+i*2.6,y-.2+[0,.5,.7,.3][i],z+7.2,2.8,.7,6,i%2?'#388e3c':'#43a047',.2);
            break;
        case 'sign': case 'placard':
            // the board of the classic: yellow, a dark edge, an exclamation mark
            z+=6;g.post(x,y,z-7.5,16,.75,'#8d6e63');g.box(x-6.6,y-.2,z+7,13.2,1.1,10.6,INK,.9);g.box(x-5.9,y+.35,z+7.7,11.8,.8,9.2,'#ffb300',.7);
            g.box(x-1.05,y+1.05,z+11.2,2.1,.3,4.6,INK,.4);g.box(x-1.05,y+1.05,z+8.7,2.1,.3,1.7,INK,.4);
            break;
        case 'dart': g.rod([x,y-2,z+1.4],[x,y+3.6,z+1.6],.62,'#cfd8dc',METAL,.2,8);for(const s of [-1,1])g.box(x-1.7*(s>0)-.2,y-3.6,z+.4,1.9,2.2,2.2,JEWEL,.2);break;
        case 'pen': g.post(x,y,z-2.2,1,.3,INK,SOFT,.85,10);g.post(x,y,z-1.2,7.2,.95,'#1e66c8',GLAZE,.95,12);g.post(x,y,z+4.6,1.2,1.05,'#cfd8dc',METAL,1.05,12);break;
        case 'testTube': g.post(x,y,z-2,9.4,1.5,'#e1f5fe',GLAZE,1.5,14);g.post(x,y,z-1.8,5.6,1.62,'#5ccf6a',LIGHT,1.62,14);g.ball(x,y,z-2,1.6,1.6,1.4,'#5ccf6a',LIGHT,12);g.post(x,y,z+7,.9,1.95,'#b0bec5',METAL,1.95,14);break;
        case 'hammer': g.post(x,y,z-2.4,11.4,.95,'#a1887f',WOOD,.85,12);g.box(x-4.4,y-1.5,z+8,8.8,3,3.1,'#78909c',.7,METAL);g.box(x+2.4,y-1.75,z+7.7,2.4,3.5,3.7,'#546e7a',.5,METAL);break;
        case 'wrench':
            g.post(x,y,z-2.4,10,1,'#a7b4bb',METAL,1,12);g.ball(x,y,z+8.2,2.3,1.1,1.9,'#a7b4bb',METAL,12);
            for(const s of [-1,1])g.rod([x+s*1.7,y,z+8.6],[x+s*2.1,y,z+12],1.05,'#a7b4bb',METAL,.75,9);
            break;
        case 'food': case 'sandwich': case 'pizza': case 'popcorn':
            g.box(x-3.3,y-1.6,z-1.4,6.6,5,1.5,'#d9a45c',.7);g.box(x-3.6,y-1.8,z,7.2,5.4,.8,'#7cb342',.35);g.box(x-3.2,y-1.5,z+.7,6.4,4.8,.8,'#e53935',.3);g.box(x-3.3,y-1.6,z+1.4,6.6,5,1.8,'#e8c27a',.9);break;
        case 'snack':
            g.box(x-2.4,y-.7,z-2,4.8,2.2,7.2,'#ffb300',.8,GLAZE);g.box(x-2.45,y+1.3,z+.2,4.9,.35,2.6,JEWEL,.15);for(const h of [-2.2,4.7])g.box(x-2.5,y-.1,z+h,5,1,.8,'#ffd54f',.2);break;
        case 'donut':
            for(const [dz,c,r] of [[.2,'#d7a86e',1.6],[1.1,'#f48fb1',1.45]])hoop(g,x,y+.6,z+dz,2.5,2.5,r,c,GLAZE,14);
            for(let i=0;i<7;i++)g.ball(x+2.5*Math.cos(i*.9+.3),y+.6+2.5*Math.sin(i*.9+.3),z+2.55,.34,.34,.26,['#fff59d','#4fc3f7','#ffffff'][i%3],SOFT,6);
            break;
        case 'cake':
            g.post(x,y+1,z-1.6,.8,6,'#eceff1',GLAZE,6,20);g.post(x,y+1,z-.8,2.7,4.7,'#f8bbd0',SOFT,4.7,20);g.post(x,y+1,z+.5,.7,4.85,'#fff3e0',SOFT,4.85,20);g.post(x,y+1,z+1.8,.9,4.9,'#ffffff',SOFT,4.7,20);
            for(let i=0;i<3;i++){const cx=x+[-2,0,2][i],cy=y+1+[.8,-1.2,.8][i];g.post(cx,cy,z+2.6,2.7,.42,['#4fc3f7','#ffd54f','#81c784'][i],SOFT,.42,8);g.ball(cx,cy,z+5.9,.5,.5,.85,'#ff9800',LIGHT,8)}
            break;
        case 'cakeSlice':
            g.post(x,y+.8,z-1.6,.7,4.3,'#eceff1',GLAZE,4.3,18);g.box(x-2.2,y-1.2,z-.9,4.4,4,1.5,'#f8bbd0',.4);g.box(x-2.25,y-1.25,z+.5,4.5,4.1,.6,'#fff3e0',.2);g.box(x-2.2,y-1.2,z+1.1,4.4,4,1.3,'#f8bbd0',.4);g.box(x-2.3,y-1.3,z+2.3,4.6,4.2,.8,'#ffffff',.35);g.ball(x,y+.8,z+3.7,.95,.95,.95,JEWEL,GLAZE,9);break;
        case 'donutBox':
            g.box(x-6,y-1,z-2,12,8,3,'#f06292',.5);g.box(x-5.4,y-.4,z+.8,10.8,6.8,.5,'#fce4ec',.2);
            for(let i=0;i<6;i++)hoop(g,x-3.5+3.5*(i%3),y+1.2+3.3*(i>2),z+1.7,.95,.95,.7,['#8d6e63','#f8bbd0','#ffcc80'][i%3],GLAZE,10);
            break;
        case 'newspaper':
            g.box(x-5,y,z-2.6,10,1.15,8.6,'#eceff1',.3);lines([[-4,8,4,1.3]],INK);g.box(x-4,y+1.1,z-.2,3.6,.25,3.4,'#90a4ae',.1);lines([[.4,3.6,2.4,.5],[.4,3.6,1.2,.5],[.4,3.6,0,.5],[-4,8,-1.4,.5]],'#78909c');break;
        case 'clipboard': case 'folder': case 'envelope': case 'book':{
            const cover={clipboard:'#795548',folder:'#f6c453',envelope:'#fafafa',book:'#1565c0'}[t];
            if(t==='envelope'){
                g.box(x-4.6,y,z-1.6,9.2,1.1,6.4,cover,.3);
                for(const s of [-1,1])g.rod([x+s*4.3,y+1.15,z+4.4],[x,y+1.25,z+1.2],.28,'#90a4ae',SOFT,.28,6);
                g.ball(x,y+1.2,z+1.4,.95,.4,.95,JEWEL,GLAZE,9);
            }else if(t==='book'){
                // open, the pages toward the reader
                for(const s of [-1,1]){g.box(x+(s>0?.1:-5.6),y+.5,z-2,5.5,.9,7.4,cover,.3);g.box(x+(s>0?.3:-5.1),y-.4,z-1.5,4.8,1,6.5,'#fafafa',.3)}
            }else{
                g.box(x-4,y,z-2.4,8,1.1,9,cover,.5);
                if(t==='clipboard'){g.box(x-3.3,y+1,z-1.7,6.6,.35,7,'#fafafa',.2);g.box(x-1.6,y+.9,z+5.3,3.2,.9,1.7,'#b0bec5',.4,METAL);lines([[-2.4,4.8,3.3,.55],[-2.4,3.8,1.8,.55],[-2.4,4.4,.3,.55]],'#90a4ae')}
                else{g.box(x-4,y,z+6,3.8,1.1,1.5,'#e0a92e',.4);g.box(x-3.2,y+.35,z+5.6,6.6,.35,1.5,'#fafafa',.1);g.box(x+.4,y+1,z+3.2,2.8,.3,1.5,'#fff8e1',.2)}
            }
            break;}
        case 'trophy':
            g.box(x-2.6,y-1.6,z-2,5.2,3.6,2.2,'#5d4037',.4);g.post(x,y,z+.1,2.4,.8,GOLD,METAL,.8,12);g.post(x,y,z+2.4,4.8,1.4,GOLD,METAL,3.4,18);
            for(const s of [-1,1])chain(g,along(6,q=>[x+s*(2.7+1.9*Math.sin(q*PI)),y,z+3.6+3*q]),.42,GOLD,METAL);
            break;
        default:{
            const parcel=/box|package/i.test(t);
            g.box(x-4,y,z-2,8,parcel?6:1.37,6,parcel?'#c8a165':prop.color||'#90a4ae',.58);
            if(parcel)g.box(x-.8,y-.1,z-2.05,1.6,6.2,6.2,'#efe0b8',.1);
        }}
    }
}
// Build the active office accessories in the same space as the hair, before
// scaling. Adding or clearing a layer must not switch to a full-sized head.
function headExtras(g,f){
    const {phones,party,courier}=f.extras;
    if(phones){
        const {hairStyle:style,headwear:hat,costume}=f.app,suit=costume&&costume!=='none';
        // cups clear a helmet, a hood or a sheet
        const wide=costume==='astronaut'?16.2:costume==='ghost'?13.6:HOODED.has(costume)?14.8:suit?13.3:hat==='headset'?13.6:12.62;
        if(f.extras.behind){
            const deep=/long|wavy|locs|braids|medium|bob|curtains/.test(style||'')||suit?16.2:13.7;
            chain(g,along(14,t=>[wide*Math.cos(t*PI),-.5-deep*Math.sin(t*PI),34.4]),.94,INK);
        }else{
            const top={beanie:51.2,cap:50.4}[hat]||hairTop(style||'short')+(hat==='headband'||!hat||hat==='none'?.75:1.4);
            chain(g,along(14,t=>[wide*Math.cos(t*PI),hat==='bow'||hat==='tiara'||hat==='beanie'?-3.6:-.5,34.15+(top-34.15)*Math.sin(t*PI)]),.94,INK);
        }
        for(let side of [-1,1]){
            g.ball((wide-.35)*side,-.5,33.42,2.32,4.15,4.93,INK,SOFT,10);
            g.ball((wide+1.01)*side,-.5,33.42,1.57,3.43,4.1,phones,GLAZE,10);
        }
    }
    if(courier){
        g.ball(0,-.52,42,13.55,12.68,7.33,'#37474f',SOFT,18);
        g.post(0,-.52,41.08,1.57,13.6,courier,SOFT,13.6,20);
        g.ball(0,10,41.12,10.82,8.75,.94,INK);
    }
    if(party){
        g.post(0,0,43.5,13.4,6.28,party,SOFT,.48,16);
        g.ball(0,0,57.26,1.47,1.47,1.47,'#ffdf47',GLAZE,8);
        for(let s of [-1,1])g.ball(s*1.7,3.05,49.85+s,.61,.61,.61,CREAM,SOFT,6);
    }
}
// Full costumes (COSTUME ids of game.js): what goes over the head. A ghost's sheet replaces the face (sheet()).
const HOODED=new Set(['ghost','astronaut','dino','lobster','chicken']);
function sheet(g,f){
    const white='#f1f4f7',closed=f.closed||f.expr==='sleepy',open=/open|talk|half|laugh/.test(f.mouth||'')&&f.mouth!=='talkShut';
    g.ball(0,0,35.4,13,12.7,12.4,white,SOFT,24);
    g.post(0,0,22.4,13,13.2,white,SOFT,12.9,24);
    for(const s of [-1,1])g.ball(s*4.6,11.7,35.6,2.1,1.5,closed?.55:2.7,INK,GLAZE,12,0,-.3*s);
    g.ball(0,12.6,29.3,open?2:1.5,.9,open?2.2:1.2,INK,SOFT,12);
}
function accessories(g,f){
    const c=f.app.costume;
    if(!c||c==='none'||c==='ghost')return;
    if(c==='santa'){
        headwear(g,'santa','#d32f2f','short');
        g.ball(0,6.1,25.9,9.4,5.9,5.5,FUR);
        g.ball(0,8.4,23.2,6,4,4.4,FUR);
        for(const s of [-1,1]){
            g.ball(s*8.6,4,29.4,2.5,3.6,4,FUR);
            g.rod([s*.3,11.3,30.5],[s*4.1,10.6,29.3],1.25,FUR,SOFT,.6,9);
        }
        g.ball(0,10.9,28.7,1.7,.5,.6,'#8d4a43');
    }else if(c==='astronaut'){
        const white='#eef1f4';
        // a helmet open at the front: a shell round the back, a rim round the face
        g.ball(0,-4.6,35,14.6,11.8,14,white,GLAZE,24);
        const rim=(k,r,color,y)=>chain(g,along(26,t=>[13.3*k*Math.cos(t*TAU),y-Math.abs(Math.cos(t*TAU))*2.2,34.6+12.7*k*Math.sin(t*TAU)]),r,color,GLAZE);
        rim(1,2.1,white,5.6);rim(.93,.85,'#90a4ae',7.7);
        g.post(0,0,21.4,2.9,11.6,'#b0bec5',METAL,12.2,22);
        for(const s of [-1,1])g.ball(14.1*s,-1,34,1.9,4.8,4.8,'#90a4ae',METAL);
        g.rod([9.4,-3,45.4],[10.8,-3,52],.55,'#90a4ae',METAL);g.ball(10.9,-3,52.8,1.6,1.6,1.6,JEWEL,GLAZE,10);
    }else{
        const color=c==='dino'?'#43a047':c==='lobster'?'#e53935':c==='chicken'?'#fdd835':'#90a4ae',shade=tone(color,.8);
        g.ball(0,-1,41,13.95,13.5,8.82,color,SOFT,22);
        // the hood comes down over the hair at the sides and the back, not over the face
        g.ball(0,-5.6,35.2,13.3,9.2,11.4,color,SOFT,20);
        if(c==='dino')g.ball(0,9.6,42.6,8.2,5.6,3.4,color,SOFT,16);
        for(const s of [-1,1]){
            g.ball(s*5,7,48,2.9,2.7,3,FUR);
            g.ball(s*5,9.4,48.2,1.35,1.2,1.6,INK,GLAZE);
            if(c==='dino')g.ball(s*2.6,15,43.5,.7,.4,.6,shade,SOFT,8);
            if(c==='lobster'){
                // claws up at both sides, feelers in front
                g.rod([s*9.4,0,45.4],[s*12.8,.6,50.4],2.1,shade,SOFT,1.8,10);
                g.ball(s*13.6,.8,54.2,3.1,2.3,4.5,color,SOFT,12,-s*.2);
                g.ball(s*10.4,.8,54.4,1.35,1.6,3.1,color,SOFT,10,s*.28);
                chain(g,[[s*2.4,8.6,48.4],[s*4,12.2,54],[s*7.4,13,57.4]],.5,shade);
            }
            if(c==='chicken')g.ball(s*13.6,-2.6,39.4,1.7,4.6,3.7,shade,SOFT,12);
        }
        if(c==='chicken'){
            g.rod([0,11.6,43.4],[0,17.2,42],2.7,'#fb8c00',SOFT,.5,12);
            for(let i=0;i<3;i++)g.ball(0,5-i*4.4,50.6+(i===1?1.3:.2),1.5,2.5,2.9,JEWEL);
            g.ball(0,13.3,39.6,1.2,1.1,1.9,JEWEL);
        }
        if(c==='dino')for(let j=0;j<4;j++)g.rod([0,3-j*4.9,[49.2,49.6,47.4,42.6][j]],[0,2-j*6.1,[54,54.2,51.2,44.4][j]],2.5,'#ffb300',SOFT,.35,9);
    }
}
function moduleModel(g,f){
    if(f.type==='breakArea'){
        plant(g,69,23,0,1,false);
        for(const [type,x,y,z] of [['kitchenCounter',80,78,0],['kitchenCounter',170,78,0],['coffeeMaker',95,105,25],['microwave',175,105,25],['toaster',212,105,25]]){
            const start=g.p.length;
            fixture(g,{type});
            for(let i=start;i<g.p.length;i+=4){g.p[i]+=x;g.p[i+1]+=y;g.p[i+2]+=z}
        }
    }else if(f.type==='radioStudio'){
        g.box(8,0,0,184,5,54,INK,2.4);
        for(let j=0;j<18;j++)g.box(11+j*10,3,3,9.54,3,48,j%2?'#363746':'#414356',1.42,SOFT);
        g.box(98,1,54,4,3,3,STEEL,1);g.box(80,0,56,40,5,10,INK,2);
        for(let x of [0,184])g.box(x,8,0,16,12,31,INK,2.2);
        for(let x of [22,175])g.box(x,45,0,3,26,17,INK,1.2);
        g.box(22,69,0,156,2,16,INK,1);
        g.box(48,70,3,104,2,10,'#12161f',1);
        g.box(22,45,16,156,26,5,DARK,2.4,WOOD);
        g.box(84,48,21,32,17,3,INK,1);
        for(let x of [48,82,134,168]){
            g.post(x,49,21,11,1,STEEL,METAL);
            g.ball(x,49,34,2.16,2.24,3.6,INK,SOFT);
        }
    }
}
function other(g,f){
    if(f.type==='petBed'){
        g.box(0,0,0,30,18,4,'#cd9564',5,SOFT);
        g.box(2,2,3,26,14,2.7,CREAM,4,SOFT);
        g.box(0,0,2,30,4,6,'#cd9564',2,SOFT);
        for(let x of [0,26])g.box(x,1,2,4,16,5,'#cd9564',2,SOFT);
    }else if(f.type==='petBowl'){
        for(let x of [5,15]){
            g.post(x,4,0,4.3,4.93,x>10?'#527e99':'#c55c50',GLAZE,4);
            g.post(x,4,4.3,.1,3.5,x>10?'#9cd6e4':'#906141');
        }
    }else if(f.type==='receptionDesk'){
        g.box(-47,-12,0,94,27,26,DARK,4,WOOD);
        for(let x=-42;x<44;x+=4)g.box(x,14,2,2.3,2,22,OAK,.81,WOOD);
        g.box(-48,-13,26,96,30,2.7,OAK,3.2,WOOD);
        monitor(g,6,-8,28.7,24,12,BRASS);plant(g,-35,0,28.7,.54,false);
    }else if(f.type==='noticeBoard'){
        g.box(0,0,-30,40,3,30,DARK,1.43,WOOD);g.box(1,2,-29,38,1.7,28,OAK,.78);
        for(let i=0;i<6;i++){
            let x=4+(i%3)*12,z=-13-Math.floor(i/3)*13;
            g.box(x,3.66,z,8.42,.56,10,i%2?CREAM:'#f1cc79',.26);
            g.ball(x+4,4.43,z+9,.8,.56,.8,'#ba4640',GLAZE,8);
        }
    }
}
// ---- Organization layer: the Branch Board and what a job leaves in the office (models/models-org.js has the voxel
// models and places them; same origins and sizes here).
// Signs as strokes in a 7 x 7 square, u to the right and v up; a lone point is a dot.
const SIGNS={
    check:[[[.9,3.5],[2.7,1.6],[6.1,5.6]]],
    cross:[[[1.2,1.2],[5.8,5.8]],[[1.2,5.8],[5.8,1.2]]],
    bang:[[[3.5,6.3],[3.5,2.9]],[[3.5,.9]]],
    bolt:[[[4.5,6.5],[2,3.45],[5,3.45],[2.6,.5]]],
    ask:[[[1.7,4.9],[2.2,6.05],[3.5,6.5],[4.8,6],[5.15,4.85],[4.5,3.85],[3.6,3.2],[3.5,2.4]],[[3.5,.75]]],
    cone:[[[3.5,6.2],[1.75,1.3]],[[3.5,6.2],[5.25,1.3]],[[.7,.9],[6.3,.9]],[[2.55,3.5],[4.45,3.5]]],
    replay:[[[3.2,5.7],[1,3.5],[3.2,1.3]],[[5.9,5.7],[3.7,3.5],[5.9,1.3]]]
};
// at(u, v): where a point of the square is in the model.
function strokes(g,name,at,r,color,mat=SOFT){
    for(const line of SIGNS[name]||[]){
        if(line.length===1){g.ball(...at(...line[0]),r*1.35,r*1.35,r*1.35,color,mat,8);continue}
        for(let i=1;i<line.length;i++)g.rod(at(...line[i-1]),at(...line[i]),r,color,mat,r,8);
        for(const p of line)g.ball(...at(...p),r,r,r,color,mat,8);
    }
}
// A stamped seal: lying (facing up at z) or standing (facing +y at y).
const SEALS={ok:['#2e7d32','check'],no:['#c62828','cross']};
function sealForm(g,kind,x,y,z,r,up){
    const s=SEALS[kind];
    if(!s)return;
    if(up)g.rod([x,y,z],[x,y,z+.7],r,s[0],SOFT,r*.94,24);
    else g.rod([x,y,z],[x,y+.7,z],r,s[0],SOFT,r*.94,24);
    const k=r/5;
    strokes(g,s[1],(u,v)=>up?[x+(u-3.5)*k,y-(v-3.5)*k,z+.8]:[x+(u-3.5)*k,y+.8,z+(v-3.5)*k],.36,'#ffffff');
}
function paperLines(g,x,y,z,rows,color='#90a4ae'){
    rows.forEach((w,i)=>g.box(x,y+i*1.9,z,w,.55,.14,color,.12));
}
// One wire loop (a lens rim, a tray's edge) in the plane z.
function hoop(g,x,y,z,rx,ry,r,color,mat=METAL,n=20){
    const p=i=>[x+rx*Math.cos(i*TAU/n),y+ry*Math.sin(i*TAU/n),z];
    for(let i=0;i<n;i++)g.rod(p(i),p(i+1),r,color,mat,r,7);
}
function orgForm(g,f){
    const c=f.tint||'#90a4ae',dark=tone(c,.74);
    switch(f.org){
    case 'folder':
        g.box(-7.4,-6.7,0,6.6,3,2.5,dark,1.1,SOFT);                       // the tab behind
        g.box(-8,-5,0,15,11,.8,dark,1.1,SOFT);
        for(let i=0;i<3;i++)g.box(-7+i*.35,-4.5+i*.12,.8+i*.42,14.6,10.2,.38,i%2?'#eceff1':'#ffffff',.5);
        g.box(-8,-5,2.05,15,11,.8,c,1.1,SOFT);
        g.box(-6.2,-3.4,2.82,7.4,6.6,.2,CREAM,.7);
        paperLines(g,-5.4,-2.3,3,[4.6,5.6,3.4]);
        sealForm(g,f.seal,3.6,1.6,2.8,3.5,true);
        break;
    case 'upright':
        g.box(-7,-2,0,15,.9,11,dark,.42,SOFT);g.box(-6.6,-2,10.4,6.2,.9,2.4,dark,.42,SOFT);
        g.box(-6.2,-1,.6,14.8,.9,11.2,'#ffffff',.3);
        g.box(-7,0,0,15,1.3,11,c,.6,SOFT);
        g.box(-5.2,1.25,3,7.2,.24,6,CREAM,.1);
        for(let i=0;i<3;i++)g.box(-4.4,1.46,7.4-i*1.7,[4.6,5.4,3.2][i],.12,.55,'#90a4ae',.05);
        sealForm(g,f.seal,4,1.2,5,3.5,false);
        break;
    case 'stamp':
        g.box(-4,-3,0,8,6,.9,'#2e7d32',1.2,SOFT);g.box(-4.2,-3.2,.9,8.4,6.4,2.4,'#455a64',1.5,GLAZE);
        g.post(0,0,3.1,5.4,1.9,'#6d4c41',WOOD,1.25);g.ball(0,0,10,3.2,3.2,2.7,'#8d6e63',WOOD,16);
        break;
    case 'ask':{
        g.post(0,0,0,1.1,4.6,DARK,WOOD,4.1,24);g.post(0,0,1,4,.8,DARK,WOOD);
        const amber='#ffc107';
        g.rod([0,-1,10.6],[0,1.2,10.6],7,'#6d4c1c',SOFT,7,32);             // a round sign with a dark rim
        g.rod([0,-1.2,10.6],[0,1.5,10.6],6.2,amber,GLAZE,6.1,32);
        strokes(g,'ask',(u,v)=>[(u-3.5)*1.25,1.65,10.6+(v-3.6)*1.25],.72,'#3e2723');
        break}
    case 'wait':{
        const wood='#9a6b4a';
        for(const z of [0,13.2]){g.post(0,0,z,1.8,5,wood,WOOD,5,28);g.post(0,0,z+.55,.7,5.3,DARK,WOOD,5.3,28)}
        for(let i=0;i<3;i++){const a=i*TAU/3+.5;g.post(4.1*Math.cos(a),4.1*Math.sin(a),1.6,11.8,.52,wood,WOOD,.52,8)}
        // two bulbs meeting in a narrow neck; the sand is the lower part of each
        const wide=z=>Math.max(.55,.55+3.15*Math.sqrt(Math.max(0,1-((Math.abs(z-5.75)-3.3)/2.9)**2)));
        for(let i=0;i<23;i++){
            const z=i/2,sand=z<3.4||(z>=7&&z<9)||(z>=4.6&&z<7);
            g.post(0,0,1.7+z,.5,wide(z),sand?'#ffb300':'#d9eef7',GLAZE,wide(z+.5),20);
        }
        break}
    case 'cone':
        g.box(-6,-6,0,12,12,1.7,'#37474f',2.4,SOFT);
        [[1.6,4.7,3.1,'#f4641e'],[4.7,3.78,2.6,'#fafafa'],[7.3,3,2.7,'#f4641e'],[10,2.2,2,'#fafafa'],[12,1.6,2.4,'#f4641e']]
            .forEach(([z,r,h,color],i,a)=>g.post(0,0,z,h,r,color,GLAZE,i+1<a.length?a[i+1][1]:.95,26));
        g.ball(0,0,14.3,.98,.98,.7,'#f4641e',GLAZE,14);
        break;
    case 'review':
        g.box(-9,-6,0,14,12,.9,'#8a5a44',1.4,WOOD);g.box(-8.2,-5.2,.9,12.4,10.4,.28,'#ffffff',.7);
        g.box(-7.6,-4.7,1.16,11.2,1.6,.16,c,.4);paperLines(g,-7.4,-1.9,1.16,[7.6,5.4,8.2,4.4]);
        g.box(-4.4,-6.8,.8,5.2,2.2,1.5,'#90a4ae',.8,METAL);g.rod([-3.4,-6.4,2.4],[-.2,-6.4,2.4],.55,'#78909c',METAL);
        g.post(3,0,3.1,.34,4.05,'#bfe6fb',GLAZE,4.05,26);
        hoop(g,3,0,3.3,4.3,4.3,.66,INK,GLAZE,22);
        g.rod([6.1,3.1,3.3],[9.2,6.2,3.3],.72,'#6d4c41',WOOD,1.05,12);g.ball(9.3,6.3,3.3,1.05,1.05,1.05,'#6d4c41',WOOD,10);
        break;
    case 'tray':{
        const n=Math.max(1,Math.min(3,f.n||1));
        g.box(-9,-6,0,17,12,1.1,'#5b6f7a',1.8,METAL);
        for(const [x,y,w,d] of [[-9,-6,1.2,12],[6.8,-6,1.2,12],[-9,-6,17,1.2]])g.box(x,y,.6,w,d,6.2,'#7d929d',.6,METAL);
        g.box(-9,5,.6,17,1,1.8,'#7d929d',.5,METAL);
        for(let i=0;i<n;i++){
            g.box(-7.2,-4.2,1.2+i*1.9,13.4,9.2,.7,'#ffffff',.6);g.box(-7.2,-4.2,1.9+i*1.9,13.4,9.2,1,i%2?tone(c,.86):c,1,SOFT);
        }
        g.box(-5.6,-2.4,1.2+n*1.9-.24,6.4,5,.24,CREAM,.6);
        g.post(6.9,-5.4,6,4.4,.55,INK,METAL);
        g.rod([6.4,-6,13],[6.4,-5.1,13],4.1,'#2e7d32',GLAZE,4,28);
        strokes(g,'check',(u,v)=>[6.4+(u-3.5)*.86,-4.95,13+(v-3.5)*.86],.52,'#ffffff');
        break}
    case 'bead':g.ball(0,0,0,2.1,2.1,2.1,c,f.lit?LIGHT:GLAZE,14);break;
    case 'arrow':g.post(0,0,0,5,.5,c,GLAZE,3.9,22);g.ball(0,0,5,3.9,3.9,1.5,tone(c,1.1),GLAZE,22);break;
    case 'ring':{
        const R=f.r-1.4,n=Math.round(f.r*.45)*2,part=a=>[R*Math.cos(a),R*Math.sin(a),.7];
        for(let i=0;i<n;i+=1)for(let j=0;j<3;j++){
            const a=(i+j*.18)*TAU/n,b=(i+(j+1)*.18)*TAU/n;
            g.rod(part(a),part(b),1.15,c,GLAZE,1.15,8);
            if(!j)g.ball(...part(a),1.15,1.15,1.15,c,GLAZE,8);
            if(j===2)g.ball(...part(b),1.15,1.15,1.15,c,GLAZE,8);
        }
        break}
    case 'people':
        g.post(0,0,0,.7,8.6,tone(c,.7),SOFT,8.4,36);g.post(0,0,.6,.7,7.6,c,SOFT,7.4,36);
        for(const x of [-3,3]){g.ball(x,-2.6,1.4,1.9,1.9,.7,'#ffffff',SOFT,16);g.box(x-2.6,.1,1.1,5.2,3.9,.9,'#ffffff',2.4,SOFT)}
        break;
    case 'again':
        g.rod([0,-1,0],[0,.4,0],6.2,'#ffffff',GLAZE,6.2,36);g.rod([0,.2,0],[0,1,0],5.4,c,GLAZE,5.3,36);
        strokes(g,'replay',(u,v)=>[(u-3.5)*1.1,1.25,(v-3.5)*1.1],.56,'#ffffff');
        break;
    case 'plate':{
        const L=(window.ORG_HEALTH||{})[f.level]||{glyph:'bang',color:'#90a4ae'};
        g.rod([0,0,0],[0,2,0],6.4,L.color,GLAZE,6.4,36);g.rod([0,1.4,0],[0,2.5,0],5.2,'#ffffff',GLAZE,5.1,36);
        strokes(g,L.glyph,(u,v)=>[(u-3.5)*1.08,2.75,(v-3.5)*1.08],L.glyph==='cone'?.5:.74,L.color);
        break}
    }
}
// The board: an easel of round legs (or the screen on its foot) with a soft-edged frame. The face is a sheet of its own.
function branchBoard(g,f){
    const col=window.FURNITURE_COLORS&&window.FURNITURE_COLORS[f.color],look=f.variant||'classic',screen=look==='screen';
    const row=typeof window._variantRow==='function'?window._variantRow({type:'branchBoard',variant:f.variant}):null;
    const id=col&&(!row||row.colors.includes(f.color))?f.color:(row?row.colors[0]:'grey'),C=(window.FURNITURE_COLORS||{})[id];
    const steel=id==='grey'||!C,frame=steel?'#aab6bd':C.t.body,leg=steel?'#90a4ae':C.t.face,mat=steel||screen?METAL:WOOD;
    if(screen){
        g.box(2,38,0,56,12,1.6,leg,5.6,METAL);g.post(30,43.4,1.4,11,2.6,leg,METAL,2.2);
        g.box(0,42,8,60,4.6,38,frame,2,GLAZE);g.box(12,40.6,16,36,2,22,tone(frame,.86),1.4,GLAZE);
        for(let i=0;i<4;i++)g.box(20,40.3,30+i*2,20,.4,.8,INK,.2);
    }else{
        for(const x of [6,54]){
            g.rod([x,45.5,14],[x,48.6,1.6],1.35,leg,mat,1.05,12);g.rod([x,44,16],[x,35.6,1.6],1.35,leg,mat,1.05,12);
            g.ball(x,48.7,1.4,1.8,1.8,1.4,INK,SOFT,12);g.ball(x,35.6,1.4,1.8,1.8,1.4,INK,SOFT,12);
        }
        g.rod([6,46.8,7],[54,46.8,7],.8,leg,mat);
        g.box(1,42.4,9,58,2.4,36,steel?'#c3ccd1':tone(frame,1.06),.5,mat===WOOD?WOOD:SOFT);
        for(const [x,z,w,h] of [[0,43.4,60,2.6],[0,8,60,2.6],[0,8,2.6,38],[57.4,8,2.6,38]])g.box(x,42,z,w,5.8,h,frame,1.25,mat);
        g.box(8,46.8,4.4,44,4,1.3,leg,1.2,mat);
        if(look==='classic')[['#d32f2f',14],['#1976d2',22],['#388e3c',30]].forEach(([c,x])=>{g.rod([x,49,6.4],[x+5,49,6.4],.72,c,SOFT);g.rod([x+5,49,6.4],[x+6.4,49,6.4],.78,'#eceff1',SOFT)});
        else ['#e53935','#1e88e5','#fdd835'].forEach((c,i)=>g.ball(26+i*4,49,6.5,1,1,.9,c,GLAZE,10));
    }
}
// The board's face, typeset: the same facts as the pixel drawing (game.js _drawBranchBoardFace) with real letters.
function boardFace(g,f,max3){
    const info=f.info,look=f.look,dark=look==='screen',cork=look==='cork',W=56,H=34,K=Math.min(18,(max3||256)/W);
    const cv=document.createElement('canvas');cv.width=Math.round(W*K);cv.height=Math.round(H*K);
    const c=cv.getContext('2d');c.scale(cv.width/W,cv.height/H);
    const sheet=(x,y,w,h,r,fill)=>{c.fillStyle=fill;c.beginPath();c.roundRect(x,y,w,h,r);c.fill()};
    c.fillStyle=dark?'#0e1726':cork?'#c49a5e':'#fbfcfd';c.fillRect(0,0,W,H);
    if(cork)for(let i=0;i<260;i++){c.fillStyle=i%2?'rgba(120,80,30,.28)':'rgba(255,232,190,.3)';c.beginPath();c.arc((i*17.3)%W,(i*11.7)%H,.18+.16*(i%3),0,TAU);c.fill()}
    c.fillStyle=info.tint;c.fillRect(0,0,W,9);c.fillStyle='rgba(0,0,0,.18)';c.fillRect(0,8.6,W,.4);
    const L=(window.ORG_HEALTH||{})[info.level],font=(n,w)=>w+' '+n+'px Inter, system-ui, sans-serif';
    c.fillStyle='#ffffff';c.textBaseline='middle';c.textAlign='left';c.font=font(5.4,700);
    let name=info.name;const room=L?43:52;
    while(name.length>1&&c.measureText(name).width>room)name=name.slice(0,-2).trimEnd()+'…';
    c.fillText(name,2,4.6);
    const line=(sign,x,y,s,color,w)=>{
        c.strokeStyle=c.fillStyle=color;c.lineWidth=w;c.lineCap=c.lineJoin='round';
        for(const p of SIGNS[sign]){
            c.beginPath();
            if(p.length===1){c.arc(x+p[0][0]*s,y+(7-p[0][1])*s,w*.62,0,TAU);c.fill();continue}
            p.forEach(([u,v],i)=>c[i?'lineTo':'moveTo'](x+u*s,y+(7-v)*s));c.stroke();
        }
    };
    if(L){c.fillStyle='#ffffff';c.beginPath();c.arc(51,4.3,3.6,0,TAU);c.fill();line(L.glyph,51-3.5*.72,4.3-3.5*.72,.72,L.color,.86)}
    const icon=(kind,x,y,color)=>{
        c.fillStyle=c.strokeStyle=color;c.lineWidth=.9;c.lineJoin=c.lineCap='round';
        if(kind==='folder'){sheet(x,y+.7,3.2,2,.6,color);sheet(x,y+1.6,7,5,.8,color)}
        else if(kind==='wait'){c.beginPath();c.moveTo(x+.8,y+.4);c.lineTo(x+6.2,y+.4);c.lineTo(x+.8,y+6.8);c.lineTo(x+6.2,y+6.8);c.closePath();c.stroke();c.beginPath();c.moveTo(x+2,y+6.4);c.lineTo(x+5,y+6.4);c.lineTo(x+3.5,y+4.8);c.fill()}
        else if(kind==='cone'){c.beginPath();c.moveTo(x+3,y+.3);c.lineTo(x+4,y+.3);c.lineTo(x+5.7,y+5.6);c.lineTo(x+1.3,y+5.6);c.closePath();c.fill();sheet(x+.2,y+5.4,6.6,1.4,.5,color);c.fillStyle=dark?'#0e1726':'#ffffff';c.fillRect(x+2,y+2.9,3,1.05)}
        else line(kind,x,y,1,color,kind==='check'?1.3:.95);
    };
    (window.ORG_BOARD_CELLS||[]).forEach((cell,k)=>{
        const x=(k%2)*28,y=9+(k>>1)*12.4,v=info[cell[0]],on=v>0;
        if(cork){sheet(x+1.4,y+1.4,25.6,10.6,.5,'rgba(60,35,10,.35)');sheet(x+1,y+.9,25.6,10.6,.5,k%3?'#fdf6df':'#ffffff');c.fillStyle='#e53935';c.beginPath();c.arc(x+6.8,y+1.3,.95,0,TAU);c.fill()}
        else if(k%2===0){c.fillStyle=dark?'#22304a':'#dfe6ea';c.fillRect(x+27.6,y+2,.5,8.6)}
        const muted=dark?'#5c7391':'#9aa7ad';
        icon(cell[1],x+3.4,y+2.9,on?(dark?C.hex(tone(cell[2],1.7)):cell[2]):muted);
        c.fillStyle=on?(dark?'#eaf4ff':'#2b3a42'):muted;c.textAlign='right';c.font=font(9.2,700);
        c.fillText(v==null?'–':v>99?'99+':String(v),x+25,y+6.9,14);
    });
    g.label=cv;
    const base=g.p.length/4;
    for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]){g.surface([u*255,v*255,0],8);g.vertex(u*W,1.9,(1-v)*H,0,1,0)}
    g.i.push(base,base+1,base+2,base,base+2,base+3);
}
S.highForm=function(m,lim,max3){
    let k=(m.owner||'').split('|'),t=k[0],f=m.form||{},g=new Shape();
    if(t==='ph'&&f.app&&(!f.decorated||f.extras)){
        head(g,f);
        accessories(g,f);
        if(f.extras)headExtras(g,f);
        fitHead(g);
    }
    if(t==='pt'&&f.app)torso(g,f);
    if(t==='pa'&&f.arms)arms(g,f,k);
    if(t==='pl')legs(g,k);
    if(t==='phip')g.box(-8,-4,9,16,8,6,k[1],2.5,SOFT);
    if(t==='ps')shoeForm(g,0,-1,0,shoeRadius(+k[2]===6),k[1],+k[3]||0);
    if(t==='pb'){
        let e=+k[4]*PI/12,p=[0,k[3]*Math.cos(e),k[3]*Math.sin(e)],r=+k[2];
        if(f.arm){
            const start=f.hand?0:SLEEVE_Z-24;
            sleevePart(g,[0,0,start],p,f.slim,k[1],f.hand&&f.hand.col,f.shirt);
            if(f.hand&&f.hand.kind==='open'&&e>0)openHand(g,p,1,f.hand.col);
        }else if(f.leg==='thigh'){
            // One joint at the knee, owned by the thigh. Never cap the
            // ankle with a sphere: it can stick straight through the sole.
            limb(g,[0,0,0],p,r*.94,r,k[1]);
        }else if(f.leg==='shin'){
            g.rod([0,0,0],p,r*.78,k[1],SOFT,r*.92);
        }else{
            g.rod([0,0,0],p,r,k[1],SOFT);
            g.ball(0,0,0,r,r,r,k[1],SOFT,8);
            g.ball(...p,r,r,r,k[1],SOFT,8);
        }
    }
    if(t.startsWith('chair:'))chair(g,t);
    if(t==='pp' && f.palette)pet(g,f,k);
    if(t==='wall')wall(g,m,k,lim);
    if(t==='slab')g.box(m.ox,m.oy,m.oz,m.w,m.d,m.n,'#343843',.22);
    if(t==='pm'&&k[1]==='mug')mug(g,0,0,0,CREAM);
    if(t==='pdi')deskItem(g,k[1]);
    if(t==='org'){if(f.org==='face')boardFace(g,f,max3);else orgForm(g,f)}
    if(t==='kitchen'&&k[1]==='breakArea'&&k[2]!=='label')fixture(g,{type:k[2]==='vend'?'vendingMachine':'waterCooler'});
    if(t==='f'){
        moduleModel(g,f);
        if(f.type==='branchSign'||f.type==='textLabel')sign(g,m,k,max3);
        if(f.variant&&(f.type==='desk'||f.type==='bossDesk'))workstation(g,f);
        other(g,f);
        fixture(g,f,k);
        if(f.type==='branchBoard')branchBoard(g,f);
        if(f.type==='clock'||f.type==='dartBoard')dial(g,f);
        if((f.type==='desk'||f.type==='bossDesk')&&!f.variant)desk(g,f,f.type==='bossDesk');
        if(f.type==='plant'||f.type==='tallPlant'){
            const tall=f.type==='tallPlant',cy=tall?39:13;
            plant(g,9,cy,0,1,tall);
            if(f.effect==='drop')g.ball(14,cy+5,tall?14.6:9.6,1.8,.6,4,'#9ccc65',SOFT,10,1.78,.64);
        }
    }
    return g.finish();
};
})(window.VOStack);
