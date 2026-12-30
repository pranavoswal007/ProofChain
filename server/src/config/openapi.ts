export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'ProofChain API',
    version: '1.1.0',
    description:
      'Delivery verification and vendor dispute management platform with automated reconciliation, EXIF/hash evidence integrity, and an append-only HMAC-SHA256 keyed event ledger.',
  },
  servers: [
    {
      url: 'http://localhost:4000/api/v1',
      description: 'Local Development Server',
    },
  ],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
      MagicLinkAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'x-magic-token',
      },
    },
    schemas: {
      UserPrincipal: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          userId: { type: 'string' },
          name: { type: 'string' },
          email: { type: 'string' },
          role: { type: 'string', enum: ['Admin', 'Manager', 'Warehouse', 'Supplier'] },
          orgId: { type: 'string' },
          supplierId: { type: 'string' },
          currency: { type: 'string' },
          blindReceiving: { type: 'boolean' },
          warehouseCanSeePrices: { type: 'boolean' },
          requireDriverSignatureOrReason: { type: 'boolean' },
          minDeliveryPhotos: { type: 'integer' },
        },
      },
      IntegrityStatus: {
        type: 'object',
        required: ['valid', 'acknowledged'],
        properties: {
          valid: { type: 'boolean' },
          brokenAtIndex: { type: 'integer', nullable: true },
          reason: { type: 'string' },
          acknowledged: { type: 'boolean' },
          acknowledgementReason: { type: 'string', nullable: true },
          acknowledgedAt: { type: 'string', format: 'date-time', nullable: true },
          acknowledgedBy: { type: 'string', nullable: true },
        },
      },
      EvidencePackSummary: {
        type: 'object',
        required: [
          'packId',
          'variant',
          'integrityValid',
          'status',
          'attestedValidAtSeq',
          'attestedHeadHash',
          'generatedAt',
        ],
        properties: {
          packId: { type: 'string' },
          variant: { type: 'string', enum: ['internal', 'shareable'] },
          integrityValid: { type: 'boolean' },
          status: { type: 'string', enum: ['pending', 'processing', 'ready', 'failed'] },
          packSha256: { type: 'string', nullable: true },
          attestedValidAtSeq: { type: 'integer' },
          attestedHeadHash: { type: 'string' },
          anchorStatus: { type: 'string', enum: ['anchored', 'unanchored'] },
          manifestCount: { type: 'integer' },
          generatedAt: { type: 'string', format: 'date-time' },
          errorMessage: { type: 'string', nullable: true },
        },
      },
      NotificationItem: {
        type: 'object',
        required: ['_id', 'type', 'title', 'read', 'createdAt'],
        properties: {
          _id: { type: 'string' },
          type: { type: 'string' },
          title: { type: 'string' },
          link: { type: 'string', nullable: true },
          read: { type: 'boolean' },
          poId: { type: 'string', nullable: true },
          disputeId: { type: 'string', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      OutboxRowSummary: {
        type: 'object',
        required: ['_id', 'template', 'status', 'attempts', 'nextAttemptAt', 'createdAt'],
        properties: {
          _id: { type: 'string' },
          template: { type: 'string' },
          status: { type: 'string', enum: ['pending', 'sending', 'sent', 'failed'] },
          attempts: { type: 'integer' },
          nextAttemptAt: { type: 'string', format: 'date-time' },
          sentAt: { type: 'string', format: 'date-time', nullable: true },
          lastError: { type: 'string', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      Supplier: {
        type: 'object',
        required: ['_id', 'name', 'email', 'contact', 'ratingMetrics'],
        properties: {
          _id: { type: 'string' },
          name: { type: 'string' },
          email: { type: 'string' },
          contact: {
            type: 'object',
            properties: {
              person: { type: 'string' },
              phone: { type: 'string' },
              address: { type: 'string' },
            },
          },
          ratingMetrics: {
            type: 'object',
            properties: {
              onTimeRate: { type: 'number' },
              accuracyRate: { type: 'number' },
              disputeCount: { type: 'number' },
              totalOrders: { type: 'number' },
              totalShipments: { type: 'number' },
              score: { type: 'number' },
            },
          },
        },
      },
      POLineItem: {
        type: 'object',
        required: ['sku', 'name', 'orderedQty', 'unitPrice'],
        properties: {
          sku: { type: 'string' },
          name: { type: 'string' },
          orderedQty: { type: 'integer', minimum: 1 },
          unitPrice: { type: 'integer', minimum: 0 },
        },
      },
      PurchaseOrder: {
        type: 'object',
        required: ['_id', 'poNumber', 'supplierId', 'lineItems', 'expectedDeliveryDate', 'status'],
        properties: {
          _id: { type: 'string' },
          poNumber: { type: 'string' },
          supplierId: {
            oneOf: [{ type: 'string' }, { $ref: '#/components/schemas/Supplier' }],
          },
          lineItems: {
            type: 'array',
            items: {
              type: 'object',
              required: ['sku', 'name'],
              properties: {
                sku: { type: 'string' },
                name: { type: 'string' },
                orderedQty: { type: 'integer', minimum: 1 },
                unitPrice: { type: 'integer', minimum: 0 },
              },
            },
          },
          expectedDeliveryDate: { type: 'string', format: 'date-time' },
          status: {
            type: 'string',
            enum: [
              'Draft',
              'Open',
              'Partially Received',
              'Received',
              'In Receiving',
              'Closed',
              'Cancelled',
            ],
          },
          totalValue: { type: 'integer' },
          blindReceiving: { type: 'boolean' },
          effectiveBlindReceiving: { type: 'boolean' },
          isDemo: { type: 'boolean' },
          paymentHold: {
            type: 'object',
            properties: {
              active: { type: 'boolean' },
              heldAmount: { type: 'integer' },
              reason: { type: 'string' },
              disputeIds: { type: 'array', items: { type: 'string' } },
              updatedAt: { type: 'string', format: 'date-time' },
            },
          },
          notes: { type: 'string' },
          fulfillmentSummary: {
            type: 'object',
            required: ['orderedUnits', 'receivedGoodUnits', 'fillRatio'],
            properties: {
              orderedUnits: { type: 'integer' },
              receivedGoodUnits: { type: 'integer' },
              fillRatio: { type: 'number' },
            },
          },
          integrityStatus: { $ref: '#/components/schemas/IntegrityStatus' },
          ledgerHead: {
            type: 'object',
            properties: {
              seq: { type: 'integer', nullable: true },
              hash: { type: 'string', nullable: true },
            },
          },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      ShipmentLineItem: {
        type: 'object',
        required: ['sku', 'receivedQty', 'damagedQty'],
        properties: {
          sku: { type: 'string' },
          receivedQty: { type: 'integer', minimum: 0 },
          damagedQty: { type: 'integer', minimum: 0 },
          damageReason: { type: 'string' },
          notes: { type: 'string' },
        },
      },
      Shipment: {
        type: 'object',
        required: [
          '_id',
          'poId',
          'deliveryNo',
          'receivedAt',
          'lineItems',
          'status',
          'isFinalDelivery',
        ],
        properties: {
          _id: { type: 'string' },
          poId: { type: 'string' },
          deliveryNo: { type: 'string' },
          receivedAt: { type: 'string', format: 'date-time' },
          lineItems: {
            type: 'array',
            items: { $ref: '#/components/schemas/ShipmentLineItem' },
          },
          status: {
            type: 'string',
            enum: ['Draft', 'Pending Verification', 'Partial', 'Matched', 'Discrepancy'],
          },
          isFinalDelivery: { type: 'boolean' },
          carrier: { type: 'string' },
          trackingNumber: { type: 'string' },
          notes: { type: 'string' },
        },
      },
      SuspiciousFlag: {
        type: 'object',
        required: ['code', 'message', 'severity'],
        properties: {
          code: {
            type: 'string',
            enum: [
              'TAKEN_BEFORE_PO',
              'TAKEN_IN_FUTURE',
              'OUTSIDE_DELIVERY_WINDOW',
              'MISSING_EXIF',
              'DUPLICATE_HASH_OTHER_SHIPMENT',
            ],
          },
          message: { type: 'string' },
          severity: { type: 'string', enum: ['info', 'warning', 'critical'] },
        },
      },
      Evidence: {
        type: 'object',
        required: [
          '_id',
          'shipmentId',
          'type',
          'url',
          'sha256',
          'severity',
          'suspiciousFlags',
          'filename',
          'mimeType',
        ],
        properties: {
          _id: { type: 'string' },
          shipmentId: { type: 'string' },
          type: { type: 'string', enum: ['photo', 'invoice', 'signature', 'document'] },
          sku: { type: 'string' },
          signatureRole: { type: 'string', enum: ['receiver', 'driver'] },
          signatureStatus: { type: 'string', enum: ['signed', 'refused', 'absent'] },
          signerName: { type: 'string' },
          signatureRefused: { type: 'boolean' },
          refusalReason: { type: 'string' },
          countAttestationHash: { type: 'string' },
          url: { type: 'string' },
          previewUrl: { type: 'string' },
          sha256: { type: 'string' },
          exif: {
            type: 'object',
            properties: {
              takenAt: { type: 'string', format: 'date-time' },
              tzKnown: { type: 'boolean' },
              gps: {
                type: 'object',
                properties: {
                  lat: { type: 'number' },
                  lng: { type: 'number' },
                },
              },
              device: { type: 'string' },
            },
          },
          suspiciousFlags: {
            type: 'array',
            items: { $ref: '#/components/schemas/SuspiciousFlag' },
          },
          severity: { type: 'string', enum: ['info', 'warning', 'critical'] },
          dedupeNotice: { type: 'string' },
          deduplicated: { type: 'boolean' },
          filename: { type: 'string' },
          mimeType: { type: 'string' },
          sizeBytes: { type: 'integer' },
          voidedAt: { type: 'string', format: 'date-time' },
          voidedBy: { type: 'string' },
          voidReason: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      DisputeDiscrepancy: {
        type: 'object',
        properties: {
          sku: { type: 'string' },
          name: { type: 'string' },
          orderedQty: { type: 'integer' },
          receivedQty: { type: 'integer' },
          damagedQty: { type: 'integer' },
          goodQty: { type: 'integer' },
          discrepancyQty: { type: 'integer' },
          classification: { type: 'string', enum: ['shortage', 'overage', 'damaged'] },
          unitPrice: { type: 'integer' },
          financialImpact: { type: 'integer' },
          taxRateBps: { type: 'integer' },
          taxAmount: { type: 'integer' },
          totalInclTax: { type: 'integer' },
        },
      },
      DisputeResolutionProposal: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['credit_note', 'replacement', 'refund', 'rejected'] },
          amount: { type: 'integer' },
          amountExTax: { type: 'integer' },
          taxAmount: { type: 'integer' },
          taxRateBps: { type: 'integer' },
          replacementQty: { type: 'integer' },
          promisedDate: { type: 'string', format: 'date-time' },
          overrideReason: { type: 'string' },
          notes: { type: 'string' },
          proposedBy: { type: 'string' },
          proposedRole: { type: 'string' },
          proposedAt: { type: 'string', format: 'date-time' },
        },
      },
      DisputeResolution: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['credit_note', 'replacement', 'refund', 'rejected'] },
          amount: { type: 'integer' },
          amountExTax: { type: 'integer' },
          taxAmount: { type: 'integer' },
          taxRateBps: { type: 'integer' },
          supplierAgreed: { type: 'boolean' },
          managerAttested: { type: 'boolean' },
          managerAttestationReason: { type: 'string' },
          replacementQty: { type: 'integer' },
          promisedDate: { type: 'string', format: 'date-time' },
          overrideReason: { type: 'string' },
          closingNote: { type: 'string' },
          notes: { type: 'string' },
          resolvedBy: { type: 'string' },
          resolvedAt: { type: 'string', format: 'date-time' },
        },
      },
      Dispute: {
        type: 'object',
        required: [
          '_id',
          'poId',
          'supplierId',
          'status',
          'version',
          'reason',
          'financialImpact',
          'slaDeadline',
        ],
        properties: {
          _id: { type: 'string' },
          shipmentId: {
            oneOf: [{ type: 'string' }, { $ref: '#/components/schemas/Shipment' }],
            nullable: true,
          },
          poId: {
            oneOf: [{ type: 'string' }, { $ref: '#/components/schemas/PurchaseOrder' }],
          },
          supplierId: {
            oneOf: [{ type: 'string' }, { $ref: '#/components/schemas/Supplier' }],
          },
          status: {
            type: 'string',
            enum: [
              'Open',
              'Supplier Notified',
              'Supplier Responded',
              'Under Review',
              'Resolved',
              'Escalated',
            ],
          },
          version: { type: 'integer' },
          reason: { type: 'string' },
          financialImpact: { type: 'integer' },
          taxTotal: { type: 'integer' },
          financialImpactInclTax: { type: 'integer' },
          slaDeadline: { type: 'string', format: 'date-time' },
          serverNow: { type: 'string', format: 'date-time' },
          acknowledgedAt: { type: 'string', format: 'date-time', nullable: true },
          supplierAcceptedInLedger: { type: 'boolean' },
          integrityStatus: { $ref: '#/components/schemas/IntegrityStatus' },
          discrepancies: {
            type: 'array',
            items: { $ref: '#/components/schemas/DisputeDiscrepancy' },
          },
          proposedResolution: {
            allOf: [{ $ref: '#/components/schemas/DisputeResolutionProposal' }],
            nullable: true,
          },
          resolution: {
            allOf: [{ $ref: '#/components/schemas/DisputeResolution' }],
            nullable: true,
          },
          supplierResponse: {
            type: 'object',
            nullable: true,
            properties: {
              action: { type: 'string' },
              contestReasonCode: { type: 'string' },
              responderName: { type: 'string' },
              message: { type: 'string' },
              respondedAt: { type: 'string', format: 'date-time' },
            },
          },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      TimelineItem: {
        type: 'object',
        required: [
          '_id',
          'seq',
          'type',
          'timestamp',
          'summary',
          'actorLabel',
          'shortHash',
          'visibility',
        ],
        properties: {
          _id: { type: 'string' },
          seq: { type: 'integer' },
          type: { type: 'string' },
          shipmentId: { type: 'string', nullable: true },
          timestamp: { type: 'string', format: 'date-time' },
          summary: { type: 'string' },
          actorLabel: { type: 'string' },
          actorRole: { type: 'string' },
          visibility: { type: 'string', enum: ['internal', 'shared'] },
          shortHash: { type: 'string' },
          evidenceId: { type: 'string', nullable: true },
          body: { type: 'string' },
        },
      },
      SupplierPortalDispute: {
        type: 'object',
        required: [
          '_id',
          'status',
          'reason',
          'poNumber',
          'supplierName',
          'currency',
          'slaDeadline',
          'serverNow',
          'financialSummary',
          'discrepancies',
          'stepUpRequired',
          'stepUpVerified',
          'evidence',
        ],
        properties: {
          _id: { type: 'string' },
          status: { type: 'string' },
          reason: { type: 'string' },
          poNumber: { type: 'string' },
          deliveryNo: { type: 'string', nullable: true },
          supplierName: { type: 'string' },
          currency: { type: 'string' },
          slaDeadline: { type: 'string', format: 'date-time' },
          serverNow: { type: 'string', format: 'date-time' },
          financialSummary: {
            type: 'object',
            properties: {
              exTax: { type: 'integer' },
              taxTotal: { type: 'integer' },
              inclTax: { type: 'integer' },
            },
          },
          discrepancies: {
            type: 'array',
            items: { $ref: '#/components/schemas/DisputeDiscrepancy' },
          },
          proposedResolution: {
            allOf: [{ $ref: '#/components/schemas/DisputeResolutionProposal' }],
            nullable: true,
          },
          resolution: {
            allOf: [{ $ref: '#/components/schemas/DisputeResolution' }],
            nullable: true,
          },
          supplierResponse: {
            type: 'object',
            nullable: true,
            properties: {
              action: { type: 'string' },
              contestReasonCode: { type: 'string' },
              responderName: { type: 'string' },
              message: { type: 'string' },
              respondedAt: { type: 'string', format: 'date-time' },
            },
          },
          acknowledgedAt: { type: 'string', format: 'date-time', nullable: true },
          stepUpRequired: { type: 'boolean' },
          stepUpVerified: { type: 'boolean' },
          evidence: {
            type: 'array',
            items: {
              type: 'object',
              required: [
                '_id',
                'type',
                'filename',
                'mimeType',
                'sha256',
                'uploadedByLabel',
                'createdAt',
              ],
              properties: {
                _id: { type: 'string' },
                type: { type: 'string' },
                sku: { type: 'string' },
                filename: { type: 'string' },
                mimeType: { type: 'string' },
                url: { type: 'string' },
                previewUrl: { type: 'string' },
                sha256: { type: 'string' },
                takenAt: { type: 'string', format: 'date-time' },
                uploadedByLabel: { type: 'string' },
                signatureRole: { type: 'string' },
                signatureStatus: { type: 'string' },
                signatureRefused: { type: 'boolean' },
                refusalReason: { type: 'string' },
                createdAt: { type: 'string', format: 'date-time' },
              },
            },
          },
        },
      },
      PaginationMeta: {
        type: 'object',
        required: ['page', 'limit', 'total', 'totalPages', 'hasNext', 'hasPrev'],
        properties: {
          page: { type: 'integer' },
          limit: { type: 'integer' },
          total: { type: 'integer' },
          totalPages: { type: 'integer' },
          hasNext: { type: 'boolean' },
          hasPrev: { type: 'boolean' },
        },
      },
    },
  },
  security: [{ BearerAuth: [] }],
  paths: {
    '/health': {
      get: {
        summary: 'Health check',
        security: [],
        responses: { '200': { description: 'Service is healthy' } },
      },
    },
    '/auth/register': {
      post: {
        summary: 'Register new organization (first user Admin) or consume inviteToken',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  orgName: { type: 'string' },
                  inviteToken: { type: 'string' },
                  name: { type: 'string' },
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8 },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Organization/user created with access JWT and httpOnly refresh cookie',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        token: { type: 'string' },
                        user: { $ref: '#/components/schemas/UserPrincipal' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/auth/refresh': {
      post: {
        summary:
          'Rotate httpOnly refresh cookie (CSRF protected) and return new in-memory access JWT',
        security: [],
        responses: {
          '200': {
            description: 'Refreshed session',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        token: { type: 'string' },
                        user: { $ref: '#/components/schemas/UserPrincipal' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/auth/logout': {
      post: {
        summary: 'Revoke refresh cookie in DB and clear auth/CSRF cookies',
        security: [],
        responses: { '200': { description: 'Logged out' } },
      },
    },
    '/auth/login': {
      post: {
        summary: 'Authenticate and receive JWT token',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Authenticated',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        token: { type: 'string' },
                        user: { $ref: '#/components/schemas/UserPrincipal' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/auth/me': {
      get: {
        summary: 'Get authenticated user principal',
        responses: {
          '200': {
            description: 'Current user details',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: { user: { $ref: '#/components/schemas/UserPrincipal' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/auth/invite': {
      post: {
        summary: 'Invite a team member or supplier user (Admin only)',
        responses: { '201': { description: 'User created' } },
      },
    },
    '/auth/invite-token': {
      post: {
        summary: 'Generate single-use invite token for onboarding org staff (Admin only)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'role'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  role: { type: 'string', enum: ['Admin', 'Manager', 'Warehouse', 'Supplier'] },
                },
              },
            },
          },
        },
        responses: { '201': { description: 'Invite token generated' } },
      },
    },
    '/organization': {
      get: {
        summary: 'Get organization profile and settings',
        responses: { '200': { description: 'Organization settings and metadata' } },
      },
    },
    '/organization/settings': {
      patch: {
        summary: 'Update organization settings (Admin only)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  currency: { type: 'string' },
                  blindReceiving: { type: 'boolean' },
                  warehouseCanSeePrices: { type: 'boolean' },
                  requireDriverSignatureOrReason: { type: 'boolean' },
                  minDeliveryPhotos: { type: 'integer' },
                  defaultSlaDays: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: { '200': { description: 'Updated organization settings' } },
      },
    },
    '/suppliers': {
      get: {
        summary: 'List suppliers with pagination and score filtering',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'minScore', in: 'query', schema: { type: 'number' } },
        ],
        responses: {
          '200': {
            description: 'Paginated suppliers',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        items: { type: 'array', items: { $ref: '#/components/schemas/Supplier' } },
                        pagination: { $ref: '#/components/schemas/PaginationMeta' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        summary: 'Create supplier (Admin, Manager)',
        responses: { '201': { description: 'Supplier created' } },
      },
    },
    '/suppliers/{id}': {
      get: {
        summary: 'Get supplier by ID',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Supplier record' } },
      },
      patch: {
        summary: 'Update supplier (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Supplier updated' } },
      },
    },
    '/purchase-orders': {
      get: {
        summary: 'List purchase orders with pagination and filters',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'supplierId', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description: 'Paginated purchase orders',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/PurchaseOrder' },
                        },
                        pagination: { $ref: '#/components/schemas/PaginationMeta' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        summary: 'Create purchase order (Admin, Manager)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['poNumber', 'supplierId', 'lineItems', 'expectedDeliveryDate'],
                properties: {
                  poNumber: { type: 'string' },
                  supplierId: { type: 'string' },
                  expectedDeliveryDate: { type: 'string', format: 'date-time' },
                  status: { type: 'string', enum: ['Draft', 'Open'] },
                  blindReceiving: { type: 'boolean' },
                  notes: { type: 'string' },
                  lineItems: { type: 'array', items: { $ref: '#/components/schemas/POLineItem' } },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Purchase order created',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/PurchaseOrder' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/purchase-orders/{id}': {
      get: {
        summary: 'Get purchase order by ID',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Purchase order details',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/PurchaseOrder' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/purchase-orders/{id}/close-receiving': {
      post: {
        summary: 'Close receiving on a PO and trigger final reconciliation (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'PO receiving closed and reconciled' } },
      },
    },
    '/purchase-orders/{id}/timeline': {
      get: {
        summary: 'Cursor-paginated PO ledger timeline redacted per caller role',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'cursor', in: 'query', schema: { type: 'integer' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50 } },
          { name: 'sortOrder', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'] } },
        ],
        responses: {
          '200': {
            description: 'Role-redacted PO timeline with cursor pagination',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/TimelineItem' },
                        },
                        nextCursor: { type: 'integer', nullable: true },
                        hasMore: { type: 'boolean' },
                        serverNow: { type: 'string', format: 'date-time' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/purchase-orders/{id}/events': {
      get: {
        summary: 'Get full PO-lifecycle HMAC hash-chained ledger events (chainId = poId)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Ordered ledger events' } },
      },
    },
    '/purchase-orders/{id}/verify': {
      get: {
        summary: 'Verify PO-lifecycle HMAC-SHA256 hash chain and ledgerHead integrity',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Chain integrity verification result',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        valid: { type: 'boolean' },
                        brokenAtIndex: { type: 'integer', nullable: true },
                        totalEvents: { type: 'integer' },
                        reason: { type: 'string' },
                        headSeq: { type: 'integer', nullable: true },
                        headHash: { type: 'string', nullable: true },
                        acknowledged: { type: 'boolean' },
                        acknowledgementReason: { type: 'string', nullable: true },
                        acknowledgedAt: { type: 'string', format: 'date-time', nullable: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/purchase-orders/{id}/integrity/acknowledge': {
      post: {
        summary:
          'Acknowledge ledger chain tamper in separate security_events audit collection (Admin only)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['reason'],
                properties: { reason: { type: 'string', minLength: 5 } },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Integrity failure acknowledged',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/IntegrityStatus' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/purchase-orders/{id}/evidence-pack': {
      post: {
        summary:
          'Start async Evidence Pack generation job (Internal or Shareable variant, Admin/Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  variant: { type: 'string', enum: ['internal', 'shareable'], default: 'internal' },
                },
              },
            },
          },
        },
        responses: {
          '202': {
            description: 'Evidence pack generation queued',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/EvidencePackSummary' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/purchase-orders/{id}/evidence-packs': {
      get: {
        summary: 'List generated Evidence Packs for a PO (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'List of Evidence Packs',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/EvidencePackSummary' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/purchase-orders/{id}/evidence-packs/{packId}': {
      get: {
        summary: 'Get Evidence Pack generation status & manifest metadata (Admin, Manager)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'packId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Pack status' } },
      },
    },
    '/purchase-orders/{id}/evidence-packs/{packId}/download': {
      get: {
        summary: 'Download generated Evidence Pack PDF (Admin, Manager)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'packId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'PDF binary download' } },
      },
    },
    '/purchase-orders/{id}/evidence-packs/{packId}/manifest': {
      get: {
        summary: 'Get Evidence Pack manifest JSON (Admin, Manager)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'packId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Manifest JSON' } },
      },
    },
    '/purchase-orders/{id}/evidence-packs/{packId}/bundle': {
      get: {
        summary:
          'Download self-contained Evidence Pack ZIP bundle (manifest.json, PDF, original files) for offline verify:pack (Admin, Manager)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'packId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'ZIP bundle download' } },
      },
    },
    '/purchase-orders/{id}/evidence-packs/{packId}/refresh-anchor': {
      post: {
        summary: 'Refresh external anchor proof onto an existing Evidence Pack (Admin, Manager)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'packId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Updated Evidence Pack anchor status and attestation' },
        },
      },
    },
    '/purchase-orders/{id}/status': {
      patch: {
        summary: 'Update purchase order status (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Status updated' } },
      },
    },
    '/shipments/draft': {
      post: {
        summary: 'Create or reuse a Draft shipment for wizard file uploads before final submit',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['poId'],
                properties: {
                  poId: { type: 'string' },
                  deliveryNo: { type: 'string' },
                  idempotencyKey: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Draft shipment created or reused',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        shipment: { $ref: '#/components/schemas/Shipment' },
                        reused: { type: 'boolean' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/shipments/{id}/submit': {
      post: {
        summary:
          'Finalize a Draft shipment idempotently (via idempotencyKey) and trigger reconciliation',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['deliveryNo', 'lineItems'],
                properties: {
                  deliveryNo: { type: 'string' },
                  receivedAt: { type: 'string', format: 'date-time' },
                  isFinalDelivery: { type: 'boolean' },
                  idempotencyKey: { type: 'string' },
                  lowPhotoReason: { type: 'string' },
                  carrier: { type: 'string' },
                  trackingNumber: { type: 'string' },
                  notes: { type: 'string' },
                  lineItems: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/ShipmentLineItem' },
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Shipment finalized and reconciled',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        shipment: { $ref: '#/components/schemas/Shipment' },
                        dispute: { $ref: '#/components/schemas/Dispute', nullable: true },
                        idempotentReplay: { type: 'boolean' },
                        blindSubmitted: { type: 'boolean' },
                        message: { type: 'string' },
                        ledgerReceipt: {
                          type: 'object',
                          nullable: true,
                          properties: {
                            seq: { type: 'integer' },
                            hash: { type: 'string' },
                            shortHash: { type: 'string' },
                          },
                        },
                        summary: {
                          type: 'object',
                          properties: {
                            overallStatus: {
                              type: 'string',
                              enum: ['matched', 'partial', 'discrepancy'],
                            },
                            totalFinancialImpact: { type: 'number' },
                            hasDiscrepancy: { type: 'boolean' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/shipments/check-delivery-no': {
      get: {
        summary: 'Check whether a deliveryNo has already been used on this PO or org',
        parameters: [
          { name: 'poId', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'deliveryNo', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'excludeShipmentId', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Duplicate check flags' } },
      },
    },
    '/shipments': {
      get: {
        summary: 'List shipments with pagination and filters',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'poId', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description: 'Paginated shipments',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        items: { type: 'array', items: { $ref: '#/components/schemas/Shipment' } },
                        pagination: { $ref: '#/components/schemas/PaginationMeta' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        summary:
          'Record shipment, run reconciliation, auto-open dispute on discrepancy, and append ledger events',
        responses: { '201': { description: 'Shipment recorded and reconciled' } },
      },
    },
    '/shipments/{id}': {
      get: {
        summary: 'Get shipment by ID',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Shipment details' } },
      },
    },
    '/shipments/{shipmentId}/events': {
      get: {
        summary: 'Get ledger events for a shipment',
        parameters: [
          { name: 'shipmentId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Ordered ledger events' } },
      },
    },
    '/shipments/{shipmentId}/verify': {
      get: {
        summary: 'Cryptographically verify HMAC-SHA256 hash chain for a shipment PO',
        parameters: [
          { name: 'shipmentId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { '200': { description: '{ valid, brokenAtIndex, totalEvents }' } },
      },
    },
    '/evidence': {
      post: {
        summary:
          'Attach evidence file (Multer/Cloudinary) with magic-byte check, raw SHA-256, EXIF, and integrity flags',
        responses: {
          '201': {
            description: 'Evidence saved and logged to ledger',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/Evidence' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/evidence/signatures': {
      post: {
        summary:
          'Upload base64 PNG receiver or driver signature (SVG rejected, PNG magic-bytes verified)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['shipmentId', 'role', 'imageBase64'],
                properties: {
                  shipmentId: { type: 'string' },
                  role: { type: 'string', enum: ['receiver', 'driver'] },
                  signerName: { type: 'string' },
                  imageBase64: { type: 'string' },
                  countSnapshot: {
                    type: 'object',
                    required: ['poId', 'lineItems'],
                    properties: {
                      poId: { type: 'string' },
                      deliveryNo: { type: 'string' },
                      lineItems: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['sku', 'receivedQty', 'damagedQty'],
                          properties: {
                            sku: { type: 'string' },
                            receivedQty: { type: 'integer' },
                            damagedQty: { type: 'integer' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Signature evidence saved and logged to ledger',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/Evidence' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/evidence/signatures/refuse': {
      post: {
        summary:
          'Record driver unavailable / refused to sign with mandatory reason and count attestation hash',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['shipmentId', 'refusalReason'],
                properties: {
                  shipmentId: { type: 'string' },
                  status: { type: 'string', enum: ['refused', 'absent'] },
                  refusalReason: { type: 'string' },
                  driverName: { type: 'string' },
                  countSnapshot: {
                    type: 'object',
                    required: ['poId', 'lineItems'],
                    properties: {
                      poId: { type: 'string' },
                      deliveryNo: { type: 'string' },
                      lineItems: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['sku', 'receivedQty', 'damagedQty'],
                          properties: {
                            sku: { type: 'string' },
                            receivedQty: { type: 'integer' },
                            damagedQty: { type: 'integer' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Driver refusal attestation saved and logged to ledger',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/Evidence' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/evidence/{id}/void': {
      post: {
        summary:
          'Void a draft evidence record with a mandatory reason (never physically deletes; retains duplicate hash)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['reason'],
                properties: { reason: { type: 'string' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Draft evidence voided and logged',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/Evidence' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/evidence/{id}/erase': {
      post: {
        summary:
          'Erase evidence media under privacy/PII policy, retain a tombstone marker, and log EVIDENCE_ERASED',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['reason'],
                properties: { reason: { type: 'string' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Evidence file erased and tombstone recorded',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        evidenceId: { type: 'string' },
                        status: { type: 'string', enum: ['erased'] },
                        erasedAt: { type: 'string', format: 'date-time' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/evidence/{id}/file': {
      get: {
        summary:
          'Authenticated evidence file stream (supports ?variant=preview for HEIC JPEG preview)',
        security: [{ BearerAuth: [] }, { MagicLinkAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          {
            name: 'variant',
            in: 'query',
            schema: { type: 'string', enum: ['original', 'preview'] },
          },
        ],
        responses: {
          '200': { description: 'Binary file stream with X-Content-Type-Options: nosniff' },
          '302': { description: 'Redirect to short-lived signed Cloudinary URL' },
          '401': { description: 'Unauthenticated or expired/revoked magic link' },
          '403': { description: 'Forbidden (other organization or out-of-scope magic link)' },
        },
      },
    },
    '/evidence/shipment/{shipmentId}': {
      get: {
        summary: 'List evidence for a shipment',
        parameters: [
          { name: 'shipmentId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description: 'Evidence list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { type: 'array', items: { $ref: '#/components/schemas/Evidence' } },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/ai/extract-invoice': {
      post: {
        summary: 'AI-assisted invoice field extraction (404 when ENABLE_AI_ASSIST=false)',
        responses: { '200': { description: 'Advisory suggestion requiring human confirmation' } },
      },
    },
    '/ai/describe-damage': {
      post: {
        summary: 'AI-assisted damage photo description (404 when ENABLE_AI_ASSIST=false)',
        responses: {
          '200': { description: 'Advisory damage description requiring human confirmation' },
        },
      },
    },
    '/disputes': {
      get: {
        summary: 'List disputes with pagination and filters',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'overdueOnly', in: 'query', schema: { type: 'boolean' } },
        ],
        responses: {
          '200': {
            description: 'Paginated disputes with serverNow',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        items: { type: 'array', items: { $ref: '#/components/schemas/Dispute' } },
                        pagination: { $ref: '#/components/schemas/PaginationMeta' },
                        serverNow: { type: 'string', format: 'date-time' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/disputes/{id}': {
      get: {
        summary: 'Get dispute details with version and serverNow',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Dispute record',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/Dispute' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/disputes/{id}/transition': {
      post: {
        summary: 'Transition dispute state with optimistic concurrency (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['to'],
                properties: {
                  to: { type: 'string' },
                  expectedVersion: { type: 'integer' },
                  reasonCode: { type: 'string' },
                  notes: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Dispute transitioned',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/Dispute' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/disputes/{id}/status': {
      patch: {
        summary: 'Legacy alias for dispute status transition (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Dispute status updated' } },
      },
    },
    '/disputes/{id}/propose-resolution': {
      post: {
        summary: 'Propose dispute resolution with optional per-line GST (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['type'],
                properties: {
                  type: {
                    type: 'string',
                    enum: ['credit_note', 'replacement', 'refund', 'rejected'],
                  },
                  amount: { type: 'integer' },
                  taxRateBps: { type: 'integer' },
                  lineTaxRates: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        sku: { type: 'string' },
                        taxRateBps: { type: 'integer' },
                      },
                    },
                  },
                  replacementQty: { type: 'integer' },
                  promisedDate: { type: 'string', format: 'date-time' },
                  overrideReason: { type: 'string' },
                  notes: { type: 'string' },
                  expectedVersion: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Resolution proposed',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/Dispute' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/disputes/{id}/resolve': {
      post: {
        summary: 'Resolve dispute with credit_note, replacement, refund, or rejected',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['type', 'faultParty'],
                properties: {
                  type: {
                    type: 'string',
                    enum: ['credit_note', 'replacement', 'refund', 'rejected'],
                  },
                  faultParty: {
                    type: 'string',
                    enum: ['supplier', 'carrier', 'internal', 'none'],
                  },
                  amount: { type: 'integer' },
                  taxRateBps: { type: 'integer' },
                  lineTaxRates: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        sku: { type: 'string' },
                        taxRateBps: { type: 'integer' },
                      },
                    },
                  },
                  supplierAgreed: { type: 'boolean' },
                  managerAttested: { type: 'boolean' },
                  managerAttestationReason: { type: 'string' },
                  replacementQty: { type: 'integer' },
                  promisedDate: { type: 'string', format: 'date-time' },
                  overrideReason: { type: 'string' },
                  closingNote: { type: 'string' },
                  notes: { type: 'string' },
                  expectedVersion: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Dispute resolved',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/Dispute' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/disputes/{id}/reopen': {
      post: {
        summary: 'Reopen a resolved dispute (Admin only)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['reason'],
                properties: {
                  reason: { type: 'string' },
                  expectedVersion: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Dispute reopened',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/Dispute' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/disputes/{id}/comments': {
      post: {
        summary: 'Append immutable ledger comment event (internal or shared)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['body'],
                properties: {
                  body: { type: 'string' },
                  visibility: { type: 'string', enum: ['internal', 'shared'] },
                },
              },
            },
          },
        },
        responses: { '201': { description: 'Comment appended to ledger' } },
      },
    },
    '/disputes/{id}/comments/{noteId}/share': {
      post: {
        summary: 'Explicitly share an internal dispute note with the supplier (logged to ledger)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'noteId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Note marked shared and logged' } },
      },
    },
    '/disputes/{id}/outbox': {
      get: {
        summary: 'List encrypted email outbox statuses for a dispute (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Outbox status list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/OutboxRowSummary' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/disputes/{id}/outbox/resend': {
      post: {
        summary:
          'Revoke prior magic links, mint fresh link, and enqueue encrypted email (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Fresh link issued and queued in outbox' } },
      },
    },
    '/notifications': {
      get: {
        summary: 'List role-rendered structured notifications and unread count',
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }],
        responses: {
          '200': {
            description: 'Notifications list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/NotificationItem' },
                        },
                        unreadCount: { type: 'integer' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/notifications/read-all': {
      post: {
        summary: 'Mark all visible notifications read for current user',
        responses: { '200': { description: 'Marked all read' } },
      },
    },
    '/notifications/{id}/read': {
      post: {
        summary: 'Mark a notification read for current user',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Marked read' } },
      },
    },
    '/reports/discrepancies': {
      get: {
        summary: 'Download Discrepancy Report as CSV (formula-safe + BOM) or PDF (Admin, Manager)',
        parameters: [
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['csv', 'pdf'] } },
          { name: 'fromDate', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'toDate', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'supplierId', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'CSV or PDF binary download' } },
      },
    },
    '/disputes/{id}/magic-link': {
      post: {
        summary: 'Issue fragment-only supplier portal magic link (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Magic-link fragment URL issued',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        tokenId: { type: 'string' },
                        portalPath: { type: 'string' },
                        portalUrl: { type: 'string' },
                        magicLinkUrl: { type: 'string' },
                        expiresAt: { type: 'string', format: 'date-time' },
                        revokedPreviousCount: { type: 'integer' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/disputes/{id}/magic-link/revoke': {
      post: {
        summary: 'Revoke all active magic links for a dispute (Admin, Manager)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Magic links revoked' } },
      },
    },
    '/disputes/{id}/magic-link/{tokenId}/revoke': {
      post: {
        summary: 'Revoke a specific magic link token (Admin, Manager)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'tokenId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Magic link revoked' } },
      },
    },
    '/supplier/session': {
      post: {
        summary: 'Exchange fragment magic-link token for scoped httpOnly supplier portal cookie',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token'],
                properties: { token: { type: 'string' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Portal session cookie issued',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        csrfToken: { type: 'string' },
                        disputeId: { type: 'string' },
                        supplierName: { type: 'string' },
                        expiresAt: { type: 'string', format: 'date-time' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/supplier/dispute': {
      get: {
        summary: 'Get strictly allowlisted supplier dispute view',
        responses: {
          '200': {
            description: 'Supplier dispute DTO',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { $ref: '#/components/schemas/SupplierPortalDispute' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/supplier/dispute/timeline': {
      get: {
        summary: 'Get shared-only supplier dispute timeline',
        responses: { '200': { description: 'Shared timeline items' } },
      },
    },
    '/supplier/dispute/verify': {
      get: {
        summary: 'Get { valid, checkedAt } ledger attestation for supplier portal',
        responses: {
          '200': {
            description: 'Chain attestation',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        valid: { type: 'boolean' },
                        checkedAt: { type: 'string', format: 'date-time' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/supplier/dispute/evidence/{id}/file': {
      get: {
        summary: 'Stream shared evidence file under supplier portal session',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Binary file stream' } },
      },
    },
    '/supplier/dispute/step-up/request': {
      post: {
        summary: 'Request 6-digit supplier step-up verification code (60s cooldown)',
        responses: { '200': { description: 'Step-up code dispatched' } },
      },
    },
    '/supplier/dispute/step-up/verify': {
      post: {
        summary: 'Verify 6-digit supplier step-up code (burned after 5 failed attempts)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['code'],
                properties: { code: { type: 'string' } },
              },
            },
          },
        },
        responses: { '200': { description: 'Step-up verified for current session' } },
      },
    },
    '/supplier/dispute/actions': {
      post: {
        summary: 'Submit attested supplier response action',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['action', 'responderName', 'attested'],
                properties: {
                  action: {
                    type: 'string',
                    enum: [
                      'acknowledge',
                      'accept_liability',
                      'contest',
                      'propose_replacement',
                      'propose_credit',
                      'accept_resolution',
                    ],
                  },
                  responderName: { type: 'string' },
                  attested: { type: 'boolean' },
                  contestReasonCode: { type: 'string' },
                  message: { type: 'string' },
                  replacementQty: { type: 'integer' },
                  promisedDate: { type: 'string', format: 'date-time' },
                  proposedAmount: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: { '200': { description: 'Supplier action recorded' } },
      },
    },
    '/supplier/dispute/evidence': {
      post: {
        summary: 'Upload supplier counter-evidence (original bytes, scoped to single dispute)',
        responses: { '201': { description: 'Counter-evidence uploaded' } },
      },
    },
    '/supplier/dispute/evidence/{id}/void': {
      post: {
        summary: 'Forbidden for suppliers (returns 403)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '403': { description: 'Forbidden' } },
      },
    },
    '/verify/{packId}': {
      get: {
        summary: 'Public Evidence Pack hash attestation check',
        security: [],
        parameters: [
          { name: 'packId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'hash', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Public verification metadata' } },
      },
    },
    '/demo/tamper': {
      post: {
        summary: 'Simulate reversible raw ledger tamper on isDemo=true PO (Admin only, DEMO_MODE)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['poId'],
                properties: { poId: { type: 'string' } },
              },
            },
          },
        },
        responses: { '200': { description: 'Tamper simulated' } },
      },
    },
    '/demo/tamper/restore': {
      post: {
        summary: 'Restore tampered demo PO event from TamperBackup (Admin only, DEMO_MODE)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['poId'],
                properties: { poId: { type: 'string' } },
              },
            },
          },
        },
        responses: { '200': { description: 'Demo tamper restored' } },
      },
    },
    '/internal/tick': {
      post: {
        summary: 'Run fenced SLA scheduler tick (requires X-Internal-Secret header)',
        security: [],
        responses: { '200': { description: 'Scheduler tick summary' } },
      },
    },
    '/anchors/now': {
      post: {
        summary: 'Trigger an immediate per-org Merkle anchor batch (Admin only)',
        responses: {
          '200': { description: 'Anchor batch created or no changes since last anchor' },
        },
      },
    },
    '/purchase-orders/{id}/anchor/verify': {
      get: {
        summary:
          'Verify external anchor inclusion, Ed25519 signature, and RFC 3161 TSA receipt for a PO',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Anchor verification result' } },
      },
    },
    '/analytics/overview': {
      get: {
        summary: 'KPI overview metrics for Admin and Manager',
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'supplierId', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Analytics overview KPIs' } },
      },
    },
    '/analytics/suppliers': {
      get: {
        summary: 'Ranked supplier scorecards for Admin and Manager',
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } },
        ],
        responses: { '200': { description: 'Supplier ranking and scorecards' } },
      },
    },
    '/analytics/suppliers/{id}/scorecard': {
      get: {
        summary: 'Detailed single-supplier scorecard with shrinkage breakdown',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } },
        ],
        responses: { '200': { description: 'Supplier scorecard breakdown' } },
      },
    },
    '/analytics/anomalies': {
      get: {
        summary: 'Rule-based delivery and evidence anomaly indicators',
        parameters: [{ name: 'includeDismissed', in: 'query', schema: { type: 'boolean' } }],
        responses: { '200': { description: 'Anomaly list with evidence links' } },
      },
    },
    '/analytics/anomalies/{id}/dismiss': {
      post: {
        summary: 'Dismiss a rule-based anomaly indicator with an audit reason',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['reason'],
                properties: {
                  reason: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { '200': { description: 'Anomaly dismissed' } },
      },
    },
  },
} as const;
