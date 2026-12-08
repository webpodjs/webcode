'use strict';
// The extension host's parent watchdog without the native addon: the parent is polled with kill(pid, 0).
let started = false;
exports.start = function (pid) {
	if (typeof pid !== 'number' || Math.round(pid) !== pid) { throw new Error('Expected integer pid!'); }
	if (started) { throw new Error('Can only monitor a single process!'); }
	started = true;
	const timer = setInterval(() => {
		try { process.kill(pid, 0); } catch (e) { if (e && e.code === 'ESRCH') { process.exit(87); } }
	}, 1000);
	timer.unref();
};
exports.exit = function (code) { process.exit(code || 0); };
