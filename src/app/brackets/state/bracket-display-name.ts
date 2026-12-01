export function bracketDisplayName(bracket: {title?: string | null; artist?: string | null} | null | undefined): string {
  return bracket?.title?.trim() || bracket?.artist?.trim() || 'Bracket';
}
