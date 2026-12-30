# Building the URY frontends

`bench build --app ury` runs the root `package.json` `build` script, which builds
`urypos` (v1), `mosaic`, `pos` (v2), `frontend`, `self-order` and `serve`. Each one
writes into `ury/public/<app>` and copies its HTML entry into `ury/www`.

## Symlinked app folders

A bench app folder is often a symlink to a git worktree
(`apps/ury -> ~/Code/.../worktrees/<branch>`). Node resolves files by their real
path, so a path such as `../../../sites/common_site_config.json` written relative
to `urypos/` or `mosaic/` points outside the bench. That used to stop
`bench build --app ury` while Vite loaded `urypos/vite.config.js`:

    Could not resolve "../../../sites/common_site_config.json"

`urypos/proxyOptions.js` and `mosaic/proxyOptions.js` now look for the bench
instead of assuming where they sit. The first `sites/common_site_config.json`
found gives `webserver_port`:

1. `FRAPPE_BENCH_PATH` or `BENCH_PATH` (the bench root), if set
2. the logical working directory (`PWD`, which keeps the symlinked `apps/ury` path)
3. the real working directory and the config's own folder, walking up

With no bench found the dev proxy targets `FRAPPE_WEBSERVER_PORT` or `8000`.
The proxy is only used by the dev server (`yarn dev`); `vite build` works
without a bench, so the frontends also build in a plain clone or in CI.

Check a symlinked layout:

    cd <bench>/apps/ury/urypos && yarn build      # builds, writes ury/www/urypos.html
    BENCH_PATH=<bench> yarn dev                   # dev proxy to the bench port
