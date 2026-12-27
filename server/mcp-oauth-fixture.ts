import { oauthChallenge, randomToken } from "./crypto.ts";

export const read = "bookkeeping:read";
export const write = "bookkeeping:write";
export const full = read + " " + write;
export type Tokens = {
  access_token: string;
  refresh_token: string;
  scope: string;
};

const redirect_uri = "https://assistant.example.test/callback";
type RequestFn = (path: string, init?: RequestInit) => Promise<Response>;

export function oauthClient(send: RequestFn) {
  function register(scope?: unknown) {
    return send("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirect_uri], scope }),
    });
  }

  function token(params: Record<string, string>) {
    return send("/oauth/token", {
      method: "POST",
      body: new URLSearchParams(params),
    });
  }

  async function client(registered?: string) {
    const response = await register(registered);
    const { client_id } = await response.json<{ client_id: string }>();
    const code_verifier = randomToken();
    const params = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri,
      code_challenge: await oauthChallenge(code_verifier),
      code_challenge_method: "S256",
    });
    const authorize = () => send("/oauth/authorize?" + params);
    return { params, authorize, client_id, code_verifier };
  }

  async function consent(api_key: string, scope?: string, registered?: string) {
    const c = await client(registered);
    if (scope !== undefined) c.params.set("scope", scope);
    const response = await c.authorize();
    const html = await response.text();
    const Cookie = response.headers.get("Set-Cookie")!.split(";")[0]!;
    const form = new URLSearchParams({ api_key, decision: "approve" });
    const hidden = /type="hidden" name="([^"]+)" value="([^"]*)"/g;
    for (const [, name, value] of html.matchAll(hidden)) {
      form.set(name!, value!);
    }
    const post = () =>
      send("/oauth/authorize", {
        method: "POST",
        headers: { Cookie },
        body: form,
      });
    async function code() {
      const approved = await post();
      const callback = new URL(approved.headers.get("Location")!);
      return {
        grant_type: "authorization_code",
        code: callback.searchParams.get("code")!,
        client_id: c.client_id,
        redirect_uri,
        code_verifier: c.code_verifier,
      };
    }
    return { post, form, code, html };
  }

  async function grant(apiKey: string, scope?: string) {
    const approval = await consent(apiKey, scope);
    const params = await approval.code();
    const response = await token(params);
    const pair = await response.json<Tokens>();
    if (pair.scope !== (scope ?? full)) throw new Error("Unexpected grant");
    return { ...pair, client_id: params.client_id };
  }

  return { register, token, client, consent, grant };
}
