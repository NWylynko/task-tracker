# Browser check of main at 651bc1f: notes for the next agent

Stopped early on 2026-12-22 for a cluster reboot. Not meant to be merged.

## Status
- TT-42: partly checked (see the ticket). Two servers taking chunks in turn is still open.
- TT-9, TT-27, TT-35, TT-38, TT-34, TT-7, TT-39, TT-40: not started.

## Scripts
Copy them to an untracked folder in the checkout and run them with `pnpm exec tsx <file>`.
Set `VERIFY_DIR` to a folder that has a `shots` subfolder. They need a dev server on port 3000,
Chromium at /usr/bin/chromium, and the database (`v_final`) and storage containers named in the scripts.
- `lib.ts`: signs a real MCP agent in once through the connect page, opens pages at any size or theme, and logs page errors and dialogs.
- `cancel-and-two-servers.ts`: the cancel part ran and passed. The two-server part in the browser never finished.
  It needs a project with the key UPL.
- `two-servers-http.ts`: the same check without a browser. It needs a ticket UPL-1 and a second dev server on
  port 3001, from another worktree with the same database and storage.

## Traps
- The first two-server runs failed because of the scripts, not the app: requests to port 3001 carried port 3000's
  origin (403), and the MCP token was read from the wrong field (it is `header.value`). Both are corrected in
  `two-servers-http.ts`, but that version HAS NOT BEEN RUN. In the browser script only the token is corrected.
- Two dev servers plus a browser pushed the load from about 3 to 14.
