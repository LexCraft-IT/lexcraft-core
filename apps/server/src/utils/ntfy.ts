/**
 * An alert to the people who look after the machines, through ntfy (`ALERTS_NTFY_URL`, the topic's whole address, and
 * `ALERTS_NTFY_TOKEN`). Without the address nothing is sent. The words are the server's own and hold counts only,
 * never a person. Rejects when ntfy does not take it; the error never carries the address, which names the topic.
 */
const TIMEOUT_MS = 5_000;

export const alertsConfigured = (): boolean => Boolean(process.env.ALERTS_NTFY_URL?.trim());

export async function sendAlert(title: string, message: string): Promise<void> {
  const url = process.env.ALERTS_NTFY_URL?.trim();
  if (!url) return;
  const token = process.env.ALERTS_NTFY_TOKEN?.trim();
  let status: number;
  try {
    const response = await fetch(url, {
      method: 'POST',
      // Header values are Latin-1: a title with other letters goes in ntfy's RFC 2047 form.
      headers: {
        Title: `=?UTF-8?B?${Buffer.from(title, 'utf8').toString('base64')}?=`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: message,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = response.status;
  } catch (error) {
    throw new Error(`ntfy not reached (${error instanceof Error ? error.name : 'unknown'})`);
  }
  if (status >= 300) throw new Error(`ntfy answered ${status}`);
}
