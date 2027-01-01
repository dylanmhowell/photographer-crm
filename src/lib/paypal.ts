import type { AppEnv } from "./env";
import { fetchWithTimeout } from "./security";

export const PAYPAL_ALLOWED_HOSTS = [
  "www.paypal.com",
  "www.sandbox.paypal.com",
  "paypal.com",
] as const;

const ORDER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export function isValidPayPalOrderId(orderId: string): boolean {
  return ORDER_ID_RE.test(orderId);
}

function paypalBase(mode: AppEnv["PAYPAL_MODE"]) {
  return mode === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
}

const paypalTokenCache = new Map<string, { token: string; expiresAt: number }>();

export async function getPayPalAccessToken(env: AppEnv): Promise<string> {
  if (!env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET) {
    throw new Error("PayPal is not configured");
  }

  const cacheKey = `${env.PAYPAL_MODE ?? "sandbox"}::${env.PAYPAL_CLIENT_ID}`;
  const cached = paypalTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.token;
  }

  const auth = btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`);
  const res = await fetchWithTimeout(`${paypalBase(env.PAYPAL_MODE)}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });

  if (!res.ok) {
    throw new Error(`PayPal auth failed (${res.status})`);
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number };
  const ttlSec =
    typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 60
      ? data.expires_in - 300
      : 3000;
  if (paypalTokenCache.size >= 8) paypalTokenCache.clear();
  paypalTokenCache.set(cacheKey, {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(30_000, ttlSec * 1000),
  });
  return data.access_token;
}

export async function createPayPalOrder(
  env: AppEnv,
  opts: {
    amountCents: number;
    subtotalCents?: number;
    taxCents?: number;
    description: string;
    returnUrl: string;
    cancelUrl: string;
    customId: string;
  },
) {
  if (!Number.isInteger(opts.amountCents) || opts.amountCents <= 0) {
    throw new Error("Invalid payment amount");
  }

  const hasTaxBreakdown =
    typeof opts.subtotalCents === "number" &&
    typeof opts.taxCents === "number" &&
    opts.taxCents > 0 &&
    opts.subtotalCents >= 0 &&
    opts.subtotalCents + opts.taxCents === opts.amountCents;

  const description = opts.description.slice(0, 127);
  const purchaseUnit: Record<string, unknown> = {
    custom_id: opts.customId,
    description,
    amount: {
      currency_code: "USD",
      value: (opts.amountCents / 100).toFixed(2),
      ...(hasTaxBreakdown
        ? {
            breakdown: {
              item_total: {
                currency_code: "USD",
                value: (opts.subtotalCents! / 100).toFixed(2),
              },
              tax_total: {
                currency_code: "USD",
                value: (opts.taxCents! / 100).toFixed(2),
              },
            },
          }
        : {}),
    },
    ...(hasTaxBreakdown
      ? {
          items: [
            {
              name: description,
              quantity: "1",
              unit_amount: {
                currency_code: "USD",
                value: (opts.subtotalCents! / 100).toFixed(2),
              },
              tax: {
                currency_code: "USD",
                value: (opts.taxCents! / 100).toFixed(2),
              },
            },
          ],
        }
      : {}),
  };

  const token = await getPayPalAccessToken(env);
  const res = await fetchWithTimeout(`${paypalBase(env.PAYPAL_MODE)}/v2/checkout/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      intent: "CAPTURE",
      purchase_units: [purchaseUnit],
      application_context: {
        return_url: opts.returnUrl,
        cancel_url: opts.cancelUrl,
        user_action: "PAY_NOW",
      },
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`PayPal order failed (${res.status}): ${text}`);
  }

  return (await res.json()) as {
    id: string;
    links: { rel: string; href: string }[];
  };
}

export type PayPalCaptureItem = {
  id: string;
  status?: string;
  custom_id?: string;
  amount?: {
    currency_code?: string;
    value?: string;
  };
};

export type PayPalCaptureResponse = {
  id: string;
  status: string;
  purchase_units?: {
    custom_id?: string;
    payments?: {
      captures?: PayPalCaptureItem[];
    };
  }[];
};

export async function capturePayPalOrder(
  env: AppEnv,
  orderId: string,
): Promise<PayPalCaptureResponse> {
  if (!isValidPayPalOrderId(orderId)) {
    throw new Error("Invalid PayPal order id");
  }

  const token = await getPayPalAccessToken(env);
  const res = await fetchWithTimeout(
    `${paypalBase(env.PAYPAL_MODE)}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    },
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`PayPal capture failed (${res.status}): ${text}`);
  }

  return (await res.json()) as PayPalCaptureResponse;
}
