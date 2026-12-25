/** The panel beside a thread: what changed in its folder, and running the project. */
export function ThreadPanel({ folder }: { folder: string }) {
  return <div data-folder={folder} />
}
