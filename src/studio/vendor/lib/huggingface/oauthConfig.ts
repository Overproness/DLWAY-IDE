// What the sign-in with Hugging Face is made of that does not need a browser: its addresses and its scopes. Kept apart from lib/huggingface/oauth.ts (a client
// module) so the metadata document, which a server route writes, can use the same words.

export const HF_CALLBACK_PATH = "/oauth/callback/huggingface";
/** What is asked for: who the person is, and creating repositories (reaching only the ones this app created). */
export const HF_SIGNIN_SCOPES = "openid profile contribute-repos";
/** The channel the callback page tells the page that opened it on. */
export const HF_SIGNIN_CHANNEL = "dlway-hf-signin";
/** Where the metadata document is: its address is the client id when no app was registered by hand. */
export const HF_CIMD_PATH = "/.well-known/oauth-cimd";
