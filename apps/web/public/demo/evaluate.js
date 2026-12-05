export async function evaluate({ flagKey, environment, userId, country }, fetchImpl = fetch, timeoutMs = 3000) {
  try {
    const response = await fetchImpl('/api/evaluate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ flagKey, environment, context: { userId, attributes: { country } } }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) {
      return { enabled: false, available: false, error: `Evaluation failed (HTTP ${response.status}).` };
    }
    const result = await response.json();
    if (result.flagKey !== flagKey || result.environment !== environment ||
        typeof result.enabled !== 'boolean' || !Number.isInteger(result.configVersion) ||
        typeof result.reason !== 'string') {
      return { enabled: false, available: false, error: 'Evaluation returned an invalid response.' };
    }
    return { enabled: result.enabled, available: true, reason: result.reason, version: result.configVersion };
  } catch (error) {
    const message = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      ? 'Evaluation timed out.'
      : 'Could not reach the flag service or read its response.';
    return { enabled: false, available: false, error: message };
  }
}
