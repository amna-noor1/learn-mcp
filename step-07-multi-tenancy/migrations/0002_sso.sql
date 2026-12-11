-- SSO providers are linked to one organization. The client secret stays in this table.
-- Apply with the other D1 auth migrations. No MCP tool writes this table.

create table "ssoProvider" ("id" text not null primary key, "issuer" text not null, "oidcConfig" text, "samlConfig" text, "userId" text not null references "user" ("id") on delete cascade, "providerId" text not null unique, "organizationId" text, "domain" text not null);

create index "ssoProvider_organizationId_idx" on "ssoProvider" ("organizationId");
