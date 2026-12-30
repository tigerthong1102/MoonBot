import { createHash } from "node:crypto";

export const digest = (value) => createHash("sha256").update(value).digest("hex");

// The same short shop code is shown in the counter selector and in payment
// and sales references. It is a display aid, never an authorization key.
export const shopCode=thread=>digest(thread).slice(0,10).toUpperCase();
