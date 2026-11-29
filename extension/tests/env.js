// Where the Fanshelf server is and how to start Python – the same on Linux, macOS and Windows.
//   FANSHELF_SERVER  server folder (default: ../server in the repository, else ../../workspace_python/Fanshelf)
//   FANSHELF_PYTHON  Python command (default: "python" on Windows, "python3" elsewhere)
const fs = require("fs");
const path = require("path");

const candidates = [path.resolve(__dirname, "../../server"), path.resolve(__dirname, "../../../workspace_python/Fanshelf")];
const SERVER_DIR = process.env.FANSHELF_SERVER
  ? path.resolve(process.env.FANSHELF_SERVER)
  : candidates.find(d => fs.existsSync(path.join(d, "fanshelf.py"))) || candidates[1];
const PYTHON = process.env.FANSHELF_PYTHON || (process.platform === "win32" ? "python" : "python3");

module.exports = { SERVER_DIR, PYTHON };
