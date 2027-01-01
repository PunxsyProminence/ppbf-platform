// What a test gets for `import styles from './X.module.css'`: every class reads
// as its own name, so a test can find `.drawer` without a CSS build. Jest cannot
// parse CSS, and Next's own class hashing is not something a test should pin.
module.exports = new Proxy({}, { get: (_target, name) => (name === '__esModule' ? false : name) });
