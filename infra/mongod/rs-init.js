// Initiates the single-node replica set once; a no-op afterwards. Run by
// streaming-mongod.service (a file, because systemd mangles quotes inside --eval).
try {
  rs.status();
} catch (error) {
  rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: '127.0.0.1:27117' }] });
}
