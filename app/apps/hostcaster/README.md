# Host-Caster, built into My Virtual Office

`bundle/` is the office copy of [Host-Caster](https://host-caster.com), the AI radio: its web app built with the
office shell (`VITE_HOSTCASTER_SHELL=office`, relative paths), served by the office at `/apps/hostcaster/` and opened
in a window of its own from the icon in the office's top-left corner. See [docs/APPS.md](../../../docs/APPS.md).

- **Version:** `bundle/office.json` (`version`, `builtAt`). The office serves the newer of this copy and an update it
  downloaded into its data folder (`apps/hostcaster/versions/<version>`).
- **Licence:** GNU AGPL-3.0 ([LICENSE](LICENSE)), the same as Host-Caster's public repository. The open-source
  packages built into it are listed with their licences in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt).
- **Source:** Host-Caster 0.1.26 (https://github.com/eliautobot/host-caster, tag/commit "Host-Caster 0.1.26") plus
  the office shell in [tools/hostcaster-office/office-shell-app.patch](../../../tools/hostcaster-office/office-shell-app.patch).
  How to rebuild it: [tools/hostcaster-office/README.md](../../../tools/hostcaster-office/README.md).
- **Name and logo:** "Host-Caster", its logo and app icon identify the official Host-Caster project and are not
  covered by the AGPL (see TRADEMARKS.md in Host-Caster's repository). This unchanged copy is shipped by the same
  authors. A changed copy needs its own name, logo and icons.
- Host-Caster's account, plans and online service are Host-Caster's own; the office never sees its sign-in.
