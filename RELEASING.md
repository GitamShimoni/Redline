# Releasing Redline

How a change gets from a branch to everyone who installed Redline from the VS Code Marketplace or Open VSX.

## How Redline reaches people

| Part | Where users get it | How it updates |
| --- | --- | --- |
| Editor extension | VS Code Marketplace (VS Code), Open VSX (Cursor) | The editor updates it by itself |
| Claude Code plugin (`claude-plugin/`) | This GitHub repo, as a Claude Code plugin marketplace | Redline offers **Update plugin** when the extension was built with a newer plugin than the installed one |

The extension carries the plugin version it was built with (`__REDLINE_PLUGIN_VERSION__`, set in `esbuild.mjs`). The plugin itself is downloaded from GitHub, so **push `main` with every release**, or the offered update finds nothing new.

Teammates who installed from a clone (`npm run setup`) keep updating from that clone, through Redline → Controls.

The extension id is `gitam.redline-inline-review` ("redline" was taken on the Marketplace). Copies from before the rename are `gitam.redline`, and their Controls panel can't find the renamed `.vsix`: those teammates run `git pull && npm run setup` once, which removes the old extension and installs the new one.

## One-time setup

1. **VS Code Marketplace**: a publisher with the ID in `package.json` (`publisher`), created at <https://marketplace.visualstudio.com/manage>.
2. **Azure DevOps token**: at `https://dev.azure.com/<your-org>/_usersSettings/tokens` → New Token:
   - Organization: **All accessible organizations**
   - Scopes: Custom defined → Show all scopes → **Marketplace: Manage**
3. **Open VSX**: sign in at <https://open-vsx.org> with GitHub, link an Eclipse account, sign the Publisher Agreement, create an access token, then create the namespace once:

   ```bash
   npx --yes ovsx create-namespace <publisher> -p <open-vsx-token>
   ```

4. **Save both tokens** in `~/.zshrc` (never in this repo). This asks for each token without showing it:

   ```bash
   read -s "t?Marketplace token: " && echo "export VSCE_PAT='$t'" >> ~/.zshrc && unset t && echo
   read -s "t?Open VSX token: " && echo "export OVSX_PAT='$t'" >> ~/.zshrc && unset t && echo
   source ~/.zshrc
   ```

5. **Check them** (prints only valid or not):

   ```bash
   npx vsce verify-pat <publisher>
   npx --yes ovsx verify-pat <publisher>
   ```

Tokens expire (the Azure one after a year at most). When `verify-pat` fails, make a new one and replace its line in `~/.zshrc`.

## Every release

1. **Finish the work on a branch** (or worktree). Add a line to `CHANGELOG.md` for anything users will notice.
2. **Ship** from the branch:

   ```bash
   npm run ship
   ```

   It merges the branch into `main` in the main checkout, runs the checks, bumps the version (and the plugin's when `claude-plugin/` changed), commits, and builds `redline-inline-review-<version>.vsix`. It stops without changing anything if there is uncommitted work or a merge conflict.

3. **Push `main`**, so the plugin update is on GitHub:

   ```bash
   git push origin main
   ```

4. **Publish** from the main checkout:

   ```bash
   npm run publish:vscode    # Visual Studio Marketplace
   npm run publish:openvsx   # Open VSX, for Cursor
   ```

5. **Check**: the new version shows on the Marketplace within about 10 minutes (Open VSX at once). In an editor with Redline from the store: Extensions → Redline → Update, then Redline → Controls should say the plugin is up to date or offer **Update plugin**.

## Good to know

- A version can be published only once. If a publish fails halfway, ship again to get a new version.
- Rich mode uses VS Code's proposed `editorInsets` API, so `publish:vscode` passes `--allow-proposed-apis editorInsets`.
- Users need Claude Code installed for the plugin. If Redline can't find the `claude` command, they can run:

  ```bash
  claude plugin marketplace add GitamShimoni/Redline
  claude plugin install redline@redline
  ```

- Claude sessions that were already open pick up a plugin update after `/reload-plugins`.
