import os from 'os';
import path from 'path';

/** Folder that holds AI Space's files (workspaces, flows, databases, ...). */
export function dataRoot(): string {
  return process.env.CLI_MANAGER_DATA_DIR || path.join(os.homedir(), '.cli-manager');
}
