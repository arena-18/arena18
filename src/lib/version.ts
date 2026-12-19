// Shared by the server and the page. It was in a client-only file until 19 Dec 2026, where the server could not call
// it: the update check answered an error whenever GitHub named a version.

/** Whether version `a` ("0.2.0") is later than `b` */
export function newerVersion(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
