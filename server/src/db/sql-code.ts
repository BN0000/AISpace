/** SQL with its strings, quoted names and comments blanked out, so keywords inside them do not count. */
export function sqlCode(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, (match) => ' '.repeat(match.length));
}
