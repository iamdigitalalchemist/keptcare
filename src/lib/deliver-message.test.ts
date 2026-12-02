import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));
const insert = vi.fn(() => ({ select: () => ({ single: async () => ({ data: { id: "LOG-1" }, error: null }) }) }));
vi.mock("@/integrations/supabase/admin", () => ({ supabaseAdmin: { from: () => ({ insert }) } }));

import { deliverMessage, type DeliverInput } from "./deliver-message";

const base: DeliverInput = {
  organisationId: "org-1",
  practiceName: "Smile Dental",
  practiceEmail: "desk@smile.co.za",
  channel: "sms",
  patient: { id: "3f2b8c1e-5d4a-4e7b-9a1c-0123456789ab", first_name: "Ana", last_name: "Lee", phone: "082 123 4567", email: "ana@x.co" },
  template: { name: "Recall", channel: "sms", subject: null, body: "Hi {{first_name}}, time for a check-up at {{practice_name}}.", variables: [] },
};

let fetchMock: ReturnType<typeof vi.fn>;
const sentBody = () => JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);

beforeEach(() => {
  process.env.SENDEXA_API_TOKEN = "t";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
  fetchMock = vi.fn(async (url: string) =>
    new Response(JSON.stringify(url.includes("/sms/") ? { data: { messageId: "M-1" } } : { messageId: "E-1" }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  insert.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("deliverMessage", () => {
  it("renders the template, adds the STOP line for marketing SMS, and logs it", async () => {
    const out = await deliverMessage({ ...base, marketing: true });
    expect(out).toMatchObject({ ok: true, logId: "LOG-1" });
    expect(sentBody()).toMatchObject({ to: "27821234567", message: "Hi Ana, time for a check-up at Smile Dental.\nReply STOP to opt out" });
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ channel: "sms", provider_message_sid: "M-1", status: "sent" }));
  });

  it("leaves one-off SMS without the STOP line", async () => {
    await deliverMessage(base);
    expect(sentBody().message).toBe("Hi Ana, time for a check-up at Smile Dental.");
  });

  it("emails as the practice with an unsubscribe footer", async () => {
    await deliverMessage({ ...base, channel: "email", template: null, message: "Results are ready", subject: "Results" });
    const body = sentBody();
    expect(body).toMatchObject({ to: "ana@x.co", subject: "Results", fromName: "Smile Dental via KeptCare", replyTo: "desk@smile.co.za" });
    expect(body.html).toContain("/unsubscribe?token=");
  });

  it("rejects bad contact details without calling Sendexa", async () => {
    const out = await deliverMessage({ ...base, patient: { ...base.patient, phone: "12" } });
    expect(out).toMatchObject({ ok: false, status: 422, retryable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("marks provider outages retryable but not rejections", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 503 }));
    expect(await deliverMessage(base)).toMatchObject({ ok: false, retryable: true });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ success: false, code: "SENDER_ID_NOT_APPROVED" }), { status: 400 }));
    expect(await deliverMessage(base)).toMatchObject({ ok: false, error: "SENDER_ID_NOT_APPROVED", retryable: false });
    expect(insert).not.toHaveBeenCalled();
  });
});
