/**
 * Wave 2 review, M1 and m1 (decision #27): inputs the screening must refuse (with the code screenText
 * gives) and legitimate text it must accept. Shared by the core tests and the database backstop tests
 * (migration 0153), so both sides hold the same cases.
 */
export const SEPARATOR_REJECTS: readonly (readonly [text: string, code: string])[] = [
  ["card 4111,1111,1111,1111", "PHONE"],
  ["call 98765_43210", "PHONE"],
  ["call 98765;43210", "PHONE"],
  ["card 4111*1111#1111|1111", "PHONE"],
  ["card 4111 , 1111 _ 1111 ; 1111", "PHONE"],
  ["call 98765     43210", "PHONE"],
  ["my cvv 123", "PAYMENT"],
  ["CVC: 4567", "PAYMENT"],
  ["the pin is 482913", "PAYMENT"],
  ["otp-123456", "PAYMENT"],
  ["e v i l . c o m", "LINK"],
  ["evil(.)com", "LINK"],
  ["evil [ . ] com", "LINK"],
  ["evil·com", "LINK"],
];

export const SEPARATOR_ACCEPTS: readonly string[] = [
  "It cost ₹1,99,999 and arrived fast",
  "Prices were ₹1,99,999, ₹2,00,000 and ₹12,500",
  "Delivered on 12/10/2026, a day early",
  "Order DM-7K3Q9 arrived in 3 days",
  "I bought 2 lamps and 1 kite for 300",
  "Plan A or B. Both work.",
  "A pin cushion for 3 friends",
  "I gave it 5 stars. Lovely.",
  "Fast · fresh · fun",
  "Mr. Rao liked it, e.g. the colour",
];
