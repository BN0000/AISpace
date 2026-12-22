/** Flag colors for agent teams, distinct on the dark canvas. */
export const TEAM_COLORS = [
  '#f43f5e', // rose
  '#22c55e', // green
  '#3b82f6', // blue
  '#f59e0b', // amber
  '#a855f7', // purple
  '#14b8a6', // teal
  '#ec4899', // pink
  '#84cc16', // lime
  '#f97316', // orange
  '#06b6d4', // cyan
  '#eab308', // yellow
  '#8b5cf6', // violet
] as const;

/**
 * The color least used by open teams, then by all teams, so teams working at the
 * same time get different flags for as long as the palette allows.
 */
export function pickTeamColor(teams: Array<{ color: string | null; status: string }>): string {
  const score = (color: string) => {
    const open = teams.filter((team) => team.color === color && team.status !== 'closed').length;
    const all = teams.filter((team) => team.color === color).length;
    return open * 10_000 + all;
  };
  let best: string = TEAM_COLORS[0];
  for (const color of TEAM_COLORS) if (score(color) < score(best)) best = color;
  return best;
}
