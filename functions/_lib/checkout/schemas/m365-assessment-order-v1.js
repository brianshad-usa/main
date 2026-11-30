// Order contract (website -> assessment agent): copied VERBATIM from brianshad-usa/m365-security-agent,
// config/order-schema.json. Keep it in sync -- when the agent's schema changes, replace the object below
// with that file's contents (unknown fields make the agent reject an order). The checkout validates every
// order against it before the hand-off. One contract for every assessment app (Microsoft 365 and Google
// Workspace since 2026-11-30): its allOf/if/then rules pair each product with its order-id prefix and
// access method. A JS module rather than a .json import so the same file loads in Cloudflare's Functions
// bundler and in Node tests.
export default {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://prolinksystems.com/schemas/m365-assessment-order/v1",
  "title": "Pro Link self-service security assessment order (website -> agent)",
  "description": "Sent by the prolinksystems.com checkout ONLY after Authorize.net confirmed the payment. Shared contract: the website validates against this file before creating the order issue; the agent validates again on intake. Never include card data, passwords or tokens.",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "schema",
    "order_id",
    "placed_at",
    "product",
    "company",
    "contact",
    "access_method",
    "payment",
    "authorization"
  ],
  "properties": {
    "schema": {
      "const": "prolink.m365-assessment-order/v1"
    },
    "order_id": {
      "type": "string",
      "pattern": "^(M365|GWS)-[0-9]{6}-[A-Z0-9]{4}$",
      "description": "<PREFIX>-YYMMDD-XXXX (M365 = Microsoft 365, GWS = Google Workspace); also the Authorize.net invoiceNumber (max 20 chars)"
    },
    "placed_at": {
      "type": "string",
      "format": "date-time"
    },
    "product": {
      "enum": [
        "m365-security-assessment",
        "gws-security-assessment"
      ]
    },
    "company": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "name",
        "domain"
      ],
      "properties": {
        "name": {
          "type": "string",
          "minLength": 2,
          "maxLength": 120
        },
        "domain": {
          "type": "string",
          "pattern": "^(?=.{4,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63}$",
          "description": "The company's Microsoft 365 email domain, e.g. acme.com"
        },
        "employees": {
          "type": "string",
          "enum": [
            "1-10",
            "11-25",
            "26-50",
            "51-100",
            "101-250",
            "251-500",
            "500+"
          ]
        },
        "phone": {
          "type": "string",
          "maxLength": 40
        }
      }
    },
    "contact": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "name",
        "email"
      ],
      "description": "The purchaser; receives the order confirmation and the report.",
      "properties": {
        "name": {
          "type": "string",
          "minLength": 2,
          "maxLength": 120
        },
        "title": {
          "type": "string",
          "maxLength": 120
        },
        "email": {
          "type": "string",
          "maxLength": 254,
          "pattern": "^[^@\\s<>\"']+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,63}$"
        },
        "phone": {
          "type": "string",
          "maxLength": 40
        }
      }
    },
    "technical_contact": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "name",
        "email"
      ],
      "description": "Optional: the Microsoft 365 Global Administrator who will approve read-only access (gets the setup email; the purchaser is copied).",
      "properties": {
        "name": {
          "type": "string",
          "minLength": 2,
          "maxLength": 120
        },
        "email": {
          "type": "string",
          "maxLength": 254,
          "pattern": "^[^@\\s<>\"']+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,63}$"
        }
      }
    },
    "google_admin_email": {
      "type": "string",
      "maxLength": 254,
      "pattern": "^[^@\\s<>\"']+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,63}$",
      "description": "Google Workspace only (required there): the client's super admin who authorizes read-only access. The read-only service account works in this admin's context; no password is ever requested."
    },
    "access_method": {
      "enum": [
        "prolink_app",
        "google_dwd"
      ],
      "description": "Always app consent, never a user account or password. prolink_app = Microsoft 365 (consent to Pro Link's read-only app + Global Reader); google_dwd = Google Workspace (the client's super admin authorizes Pro Link's service account for read-only scopes)."
    },
    "payment": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "processor",
        "transaction_id",
        "amount",
        "currency",
        "status"
      ],
      "properties": {
        "processor": {
          "const": "authorize.net"
        },
        "transaction_id": {
          "type": "string",
          "pattern": "^[0-9]{1,20}$"
        },
        "amount": {
          "type": "string",
          "pattern": "^[0-9]+\\.[0-9]{2}$"
        },
        "currency": {
          "const": "USD"
        },
        "status": {
          "const": "captured"
        },
        "verified_at": {
          "type": "string",
          "format": "date-time"
        },
        "card_last4": {
          "type": "string",
          "pattern": "^[0-9]{4}$"
        }
      }
    },
    "authorization": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "accepted",
        "terms_version",
        "accepted_at",
        "signer_name"
      ],
      "description": "The client's authorization for Pro Link to perform a read-only assessment of their tenant.",
      "properties": {
        "accepted": {
          "const": true
        },
        "terms_version": {
          "type": "string",
          "maxLength": 40
        },
        "accepted_at": {
          "type": "string",
          "format": "date-time"
        },
        "signer_name": {
          "type": "string",
          "minLength": 2,
          "maxLength": 120
        },
        "signer_title": {
          "type": "string",
          "maxLength": 120
        },
        "ip": {
          "type": "string",
          "maxLength": 45
        }
      }
    },
    "test": {
      "type": "boolean",
      "description": "true for Authorize.net SANDBOX orders: the agent validates the order and replies on the issue, but registers nothing and emails no one"
    },
    "pre_call_requested": {
      "type": "boolean"
    },
    "notes": {
      "type": "string",
      "maxLength": 1000
    },
    "source": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "page": {
          "type": "string",
          "maxLength": 200
        },
        "utm_source": {
          "type": "string",
          "maxLength": 100
        },
        "utm_medium": {
          "type": "string",
          "maxLength": 100
        },
        "utm_campaign": {
          "type": "string",
          "maxLength": 100
        },
        "gclid": {
          "type": "string",
          "maxLength": 200
        }
      }
    }
  },
  "allOf": [
    {
      "if": {
        "properties": {
          "product": {
            "const": "gws-security-assessment"
          }
        },
        "required": [
          "product"
        ]
      },
      "then": {
        "required": [
          "google_admin_email"
        ],
        "properties": {
          "access_method": {
            "const": "google_dwd"
          },
          "order_id": {
            "pattern": "^GWS-"
          }
        }
      }
    },
    {
      "if": {
        "properties": {
          "product": {
            "const": "m365-security-assessment"
          }
        },
        "required": [
          "product"
        ]
      },
      "then": {
        "properties": {
          "access_method": {
            "const": "prolink_app"
          },
          "order_id": {
            "pattern": "^M365-"
          },
          "google_admin_email": false
        }
      }
    }
  ]
};
