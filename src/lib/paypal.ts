import type { AppEnv } from "./env";

function paypalBase(mode: AppEnv["PAYPAL_MODE"]) {
  return mode === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
}

export async function getPayPalAccessToken(env: AppEnv): Promise<string> {
  if (!env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET) {
    throw new Error("PayPal is not configured");
  }

  const auth = btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`);
  const res = await fetch(`${paypalBase(env.PAYPAL_MODE)}/v1/oauth2/token`, {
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

  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

export async function createPayPalOrder(
  env: AppEnv,
  opts: {
    amountCents: number;
    description: string;
    returnUrl: string;
    cancelUrl: string;
    customId: string;
  },
) {
  const token = await getPayPalAccessToken(env);
  const res = await fetch(`${paypalBase(env.PAYPAL_MODE)}/v2/checkout/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      intent: "CAPTURE",
      purchase_units: [
        {
          custom_id: opts.customId,
          description: opts.description,
          amount: {
            currency_code: "USD",
            value: (opts.amountCents / 100).toFixed(2),
          },
        },
      ],
      application_context: {
        return_url: opts.returnUrl,
        cancel_url: opts.cancelUrl,
        user_action: "PAY_NOW",
      },
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`PayPal order failed: ${text}`);
  }

  return (await res.json()) as {
    id: string;
    links: { rel: string; href: string }[];
  };
}

export async function capturePayPalOrder(env: AppEnv, orderId: string) {
  const token = await getPayPalAccessToken(env);
  const res = await fetch(
    `${paypalBase(env.PAYPAL_MODE)}/v2/checkout/orders/${orderId}/capture`,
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
    throw new Error(`PayPal capture failed: ${text}`);
  }

  return (await res.json()) as {
    id: string;
    status: string;
    purchase_units?: {
      payments?: { captures?: { id: string }[] };
    }[];
  };
}
