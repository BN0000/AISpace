import path from 'path';

/** The server folder (this file sits in server/src or, built, in server/dist). */
export const SERVER_DIR = path.resolve(__dirname, '..');
/** The repository root. */
export const REPO_ROOT = path.resolve(SERVER_DIR, '..');
