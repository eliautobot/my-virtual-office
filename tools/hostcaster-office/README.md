# Rebuilding the Host-Caster office copy

`app/apps/hostcaster/bundle` is built from Host-Caster's public source plus the office shell in
`office-shell-app.patch` (Host-Caster's `app/` folder only: the office shell `core/native/office.ts`,
`core/office/shell.ts`, the office's music folders and Your devices streaming, the mixer's outside level used for
ducking, and `scripts/build-office.mjs`).

```bash
git clone https://github.com/eliautobot/host-caster.git
cd host-caster
git apply /path/to/my-virtual-office/tools/hostcaster-office/office-shell-app.patch
cd app
npm ci
node scripts/build-office.mjs --out /tmp/hostcaster-office
# the built web app is /tmp/hostcaster-office/host-caster-office-<version> (index.html, office.json, assets):
rm -rf /path/to/my-virtual-office/app/apps/hostcaster/bundle
cp -a /tmp/hostcaster-office/host-caster-office-<version> /path/to/my-virtual-office/app/apps/hostcaster/bundle
```

Requires Node.js 22 or newer. Then run `tests/test_vo_apps.py` and the Apps browser test (see docs/APPS.md). When a
Host-Caster release includes the office shell, this patch is no longer needed: build from that release instead.
