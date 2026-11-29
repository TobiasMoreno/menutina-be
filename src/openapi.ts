import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

const methods = ['get', 'post', 'put', 'patch', 'delete'] as const;
export function contract(app: INestApplication) {
  const options = new DocumentBuilder()
    .setTitle('Menutina')
    .setDescription(
      'API REST de Menutina. Toda operación con bearer exige una persona admitida salvo las marcadas como identidad. Los errores comparten el esquema ApiError.',
    )
    .setVersion('1.1.0')
    .addBearerAuth()
    .build();
  const doc = SwaggerModule.createDocument(app, options);
  doc.components ??= {};
  doc.components.schemas ??= {};
  doc.components.schemas.ApiError = {
    type: 'object',
    required: ['code', 'message', 'requestId'],
    properties: {
      code: {
        type: 'string',
        description:
          'Código estable. Ej.: NOT_ADMITTED, INVITATION_REQUIRED, REVISION_CONFLICT.',
      },
      message: { type: 'string' },
      requestId: { type: 'string', format: 'uuid' },
      fields: {
        type: 'array',
        items: { type: 'string' },
        description: 'Rutas inválidas en errores 400.',
      },
    },
  };
  for (const [path, route] of Object.entries(doc.paths)) {
    for (const method of methods) {
      const operation = route[method];
      if (!operation) continue;
      const codes: Record<string, string> = {
        '429': 'Límite técnico',
        '500': 'Error interno',
      };
      if (!path.endsWith('live')) codes['503'] = 'Dependencia indisponible';
      if (operation.security?.length) {
        codes['401'] = 'Identidad inválida';
        if (!path.endsWith('session')) codes['403'] = 'Sin admisión o permiso';
      }
      if (operation.parameters?.length || operation.requestBody)
        codes['400'] = 'Solicitud inválida';
      if (method !== 'get') {
        codes['413'] = 'Cuerpo excesivo';
        codes['422'] = 'Regla de negocio';
      }
      if (method === 'put' || /revoke|invitations$/.test(path))
        codes['409'] = 'Revisión desactualizada o estado incompatible';
      if (
        /preferences|nutrition-goals|revoke/.test(path) &&
        method !== 'delete'
      )
        codes['404'] = 'Recurso no configurado o inexistente';
      for (const [status, description] of Object.entries(codes))
        operation.responses[status] ??= {
          description,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ApiError' },
            },
          },
        };
      for (const response of Object.values(operation.responses)) {
        if (response && !('$ref' in response))
          response.headers = {
            'X-Request-Id': {
              description: 'Correlación de operación',
              schema: { type: 'string', format: 'uuid' },
            },
          };
      }
    }
  }
  return doc;
}
