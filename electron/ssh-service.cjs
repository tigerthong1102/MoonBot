// OpenSSH forwards only to the remote server's Unix listener. That listener treats every caller as remote.
function managedSocket(home, port) {
  if (typeof home !== "string" || !home.startsWith("/") || home.includes(":") || [...home].some(char => char < " " || char.charCodeAt(0) === 127) || home.split("/").includes("..") || !Number.isInteger(port) || port < 1024 || port > 65535) return null;
  const socket = home.replace(/\/+$/, "") + "/.startupbot-ssh-" + port + ".sock";
  return Buffer.byteLength(socket) <= 103 ? socket : null;
}
function validManagedSocket(socket, port) {
  if (typeof socket !== "string") return false;
  const slash = socket.lastIndexOf("/");
  return slash >= 0 && managedSocket(socket.slice(0, slash) || "/", port) === socket;
}
module.exports = { managedSocket, validManagedSocket };
