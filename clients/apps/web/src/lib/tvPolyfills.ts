// Run before importing Solid or the platform adapter. Vite lowers syntax for Chromium 68
// but doesn't provide built-ins, including the ones used by its own lazy-import preloader.
import "core-js/modules/web.queue-microtask.js"; // Solid createResource
import "core-js/modules/es.global-this.js"; // platform and device detection
import "core-js/modules/es.promise.all-settled.js"; // Vite's production preloader
import "core-js/modules/es.array.flat.js"; // Solid splitProps
import "core-js/modules/es.array.flat-map.js"; // mock IPTV genres
