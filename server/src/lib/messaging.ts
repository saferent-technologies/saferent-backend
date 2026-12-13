import { env } from "../config/env";
import { msisdn } from "./messagingRules";

export { inSendWindow, msisdn } from "./messagingRules";

/*
 * Template messages outside the apps: SMS (MSG91 Flow, DLT approved) and WhatsApp (Meta Cloud API).
 * Variables are passed positionally (var1, var2 … / body parameters 1, 2 …) to an approved template.
 * Never logs the phone number, the variables or the provider response: callers log template + result only.
 */

export type SendResult = "SENT" | "SKIPPED" | "FAILED";

const TIMEOUT_MS = 10_000;

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<boolean> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/** SMS through an MSG91 Flow template (template id from Billing > Settings). */
export async function sendSmsTemplate(phone: string | null | undefined, templateId: string | null | undefined, vars: string[]): Promise<SendResult> {
  const to = msisdn(phone);
  if (!to || !templateId || env.SMS_PROVIDER === "off") return "SKIPPED";
  if (env.SMS_PROVIDER === "console") {
    console.info("[messaging] sms (console)", { templateId });
    return "SENT";
  }
  if (!env.MSG91_AUTH_KEY) return "SKIPPED";
  const recipient: Record<string, string> = { mobiles: to };
  vars.forEach((v, i) => (recipient[`var${i + 1}`] = v));
  return (await post("https://control.msg91.com/api/v5/flow", { authkey: env.MSG91_AUTH_KEY }, { template_id: templateId, short_url: "0", recipients: [recipient] })) ? "SENT" : "FAILED";
}

/** WhatsApp through an approved Meta template (name from Billing > Settings, language en). */
export async function sendWhatsAppTemplate(phone: string | null | undefined, templateName: string | null | undefined, vars: string[], language = "en"): Promise<SendResult> {
  const to = msisdn(phone);
  if (!to || !templateName || env.WHATSAPP_PROVIDER === "off") return "SKIPPED";
  if (env.WHATSAPP_PROVIDER === "console") {
    console.info("[messaging] whatsapp (console)", { template: templateName });
    return "SENT";
  }
  if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) return "SKIPPED";
  const body = {
    messaging_product: "whatsapp",
    to,
    type: "template",
    template: { name: templateName, language: { code: language }, components: [{ type: "body", parameters: vars.map((text) => ({ type: "text", text })) }] },
  };
  return (await post(`https://graph.facebook.com/v20.0/${encodeURIComponent(env.WHATSAPP_PHONE_NUMBER_ID)}/messages`, { authorization: `Bearer ${env.WHATSAPP_TOKEN}` }, body)) ? "SENT" : "FAILED";
}

