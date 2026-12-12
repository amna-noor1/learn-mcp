// Two companies, same three subjects, different rules. Dedicated Traders allows a smaller discount.
// The signed-in company is one of these when the session was created in step 07.
// scripts/embed-policies.ts also loads any extra shared organization id listed below.

export const SHARED_ORG_ID = "Uza6OeEHWNTmvJYroX7dFTgveosZA5BI";
export const DEDICATED_ORG_ID = "JpnfPwPaeNL1xC45ckp9yqSnDdHI4RLP";

// Filled in after reading the auth database. Empty means only the two sales companies above.
export const EXTRA_SHARED_ORG_IDS: string[] = [
  "R64aCpKTxJKNgZWdK30zcbcaLQVjcWVy",
  "Gs8JZFGVMXsc0UosV7NlzCt9dcRPbvXD",
  // Created when the connector signed in and this account had no company yet.
  "sAQzS24oGkukl3Fv3BDd4eLxqL0SVYt6",
];

export type PolicyDocument = {
  document_id: string;
  title: string;
  body: string;
};

export const SHARED_POLICIES: PolicyDocument[] = [
  {
    document_id: "discounts",
    title: "Discounts",
    body: [
      "1. A salesperson may give a returning customer a discount of up to 15 percent off the list price.",
      "2. A new customer may receive a discount of at most 5 percent on the first order.",
      "3. A discount above the company limit needs a manager's written approval before the order is saved.",
      "4. Free shipping is not a discount and does not count toward the discount limit.",
    ].join("\n"),
  },
  {
    document_id: "returns",
    title: "Returns",
    body: [
      "1. Unopened goods can be returned within 14 days of delivery for a full refund. A customer can return unopened goods.",
      "2. Opened items can be returned within 7 days and the refund is 80 percent of the price paid.",
      "3. Furniture can be returned only when it arrives damaged, and the customer must send a photo the same day.",
      "4. Refunds are paid back to the original payment method within 10 business days.",
    ].join("\n"),
  },
  {
    document_id: "credit",
    title: "Credit",
    body: [
      "1. An approved customer may buy on credit and pay within 30 days of the invoice date.",
      "2. A new customer pays before the goods leave the warehouse and cannot buy on credit.",
      "3. An account more than 15 days overdue cannot place another credit order.",
      "4. Credit limits are reviewed every January by the account owner.",
    ].join("\n"),
  },
];

export const DEDICATED_POLICIES: PolicyDocument[] = [
  {
    document_id: "discounts",
    title: "Discounts",
    body: [
      "1. A salesperson may give a returning customer a discount of up to 8 percent off the list price.",
      "2. A new customer pays the list price and does not receive a discount on the first order.",
      "3. A discount above 8 percent needs a director's written approval before the order is saved.",
      "4. Free shipping is not a discount and does not count toward the discount limit.",
    ].join("\n"),
  },
  {
    document_id: "returns",
    title: "Returns",
    body: [
      "1. Unopened goods can be returned within 30 days of delivery for a full refund.",
      "2. A customer cannot return opened items, and there is no refund on opened items.",
      "3. Furniture can be returned only when it arrives damaged, and the customer must send a photo the same day.",
      "4. Refunds are paid back to the original payment method within 15 business days.",
    ].join("\n"),
  },
  {
    document_id: "credit",
    title: "Credit",
    body: [
      "1. An approved customer may buy on credit and pay within 45 days of the invoice date.",
      "2. A new customer pays before the goods leave the warehouse and cannot buy on credit.",
      "3. An account more than 7 days overdue cannot place another credit order.",
      "4. Credit limits are reviewed every July by the finance lead.",
    ].join("\n"),
  },
];

export const PRODUCT_DESCRIPTIONS: { name: string; description: string }[] = [
  { name: "Notebook A5", description: "A small lined notebook, product code NB-A5, for everyday notes." },
  { name: "Gel Pen Set", description: "A set of gel pens, product code PEN-GEL, for writing on paper." },
  { name: "Desk Lamp", description: "A desk lamp, product code LAMP-01, that lights a workspace." },
  { name: "USB Hub", description: "A USB hub, product code USB-HUB, for connecting several devices to one computer." },
  { name: "Wireless Mouse", description: "A wireless computer mouse, product code MOUSE-WL, for pointing on a screen." },
  { name: "Office Chair", description: "An office chair, product code CHAIR-01, for sitting at a desk." },
];
