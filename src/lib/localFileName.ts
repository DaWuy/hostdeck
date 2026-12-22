const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/**
 * Turns a remote file name into one that is safe to create in a local folder. Linux allows
 * names such as `..\..\x.bat`, which Windows would resolve to a path outside that folder.
 */
export function toLocalFileName(remoteName: string): string {
  const name = remoteName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
  if (!name) return "_";
  return RESERVED.test(name) ? `_${name}` : name;
}
