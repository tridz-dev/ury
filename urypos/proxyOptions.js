// Dev-server proxy to the bench web server.
//
// The bench is found without assuming where this folder sits: under
// `bench build` the app dir is often a symlink (apps/ury -> a git worktree),
// and Node resolves files by their real path, so a fixed
// `../../../sites/common_site_config.json` points outside the bench and the
// build used to fail before compiling anything. Lookup order:
//   1. FRAPPE_BENCH_PATH / BENCH_PATH (the bench root)
//   2. the logical working directory (PWD keeps the symlinked apps/ury path)
//   3. the real working directory and this file's folder, walking up
// The first `sites/common_site_config.json` found gives `webserver_port`;
// without one the proxy targets FRAPPE_WEBSERVER_PORT or 8000. The proxy is
// only used by `vite` (dev server); `vite build` does not need a bench.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));

function findSitesConfig() {
	const roots = [process.env.FRAPPE_BENCH_PATH, process.env.BENCH_PATH].filter(Boolean);
	const starts = [process.env.PWD, process.cwd(), here].filter(Boolean);
	for (const root of roots) {
		const file = path.join(root, 'sites', 'common_site_config.json');
		if (fs.existsSync(file)) return file;
	}
	for (const start of starts) {
		let dir = path.resolve(start);
		for (;;) {
			const file = path.join(dir, 'sites', 'common_site_config.json');
			if (fs.existsSync(file)) return file;
			const parent = path.dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	}
	return null;
}

function webserverPort() {
	const file = findSitesConfig();
	if (file) {
		try {
			const port = JSON.parse(fs.readFileSync(file, 'utf8')).webserver_port;
			if (port) return port;
		} catch (e) {
			console.warn(`proxyOptions: cannot read ${file}: ${e.message}`);
		}
	}
	return process.env.FRAPPE_WEBSERVER_PORT || 8000;
}

const webserver_port = webserverPort();

export default {
	'^/(app|api|assets|files)': {
		target: `http://localhost:${webserver_port}`,
		ws: true,
		router: function(req) {
			const site_name = req.headers.host.split(':')[0];
			return `http://${site_name}:${webserver_port}`;
		}
	}
};
