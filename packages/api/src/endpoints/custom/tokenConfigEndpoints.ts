/**
 * Custom endpoints whose fetched model list states each model's context size.
 *
 * LibreChat reads context sizes from a model list only for the endpoints in `FetchTokenConfig`.
 * For any other custom endpoint it falls back to a size it knows by model name, or to 32,000
 * tokens for a name it cannot place (a gateway's route names, for example). A gateway that
 * states the sizes in its `/v1/models` answer is named in
 * `CUSTOM_ENDPOINTS_FETCH_TOKEN_CONFIG` (comma separated, any case), and its list is then read
 * for each request, so a changed size shows on the next message. Read on each call.
 */
export function fetchesTokenConfig(endpoint: string): boolean {
  const list = process.env.CUSTOM_ENDPOINTS_FETCH_TOKEN_CONFIG;
  if (!list || !endpoint) {
    return false;
  }
  const name = endpoint.toLowerCase();
  return list
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .includes(name);
}
