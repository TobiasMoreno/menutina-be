import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function contract(app: INestApplication) {
  const options = new DocumentBuilder()
    .setTitle('Menutina')
    .setDescription('Contrato de la fundación local.')
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();
  const doc = SwaggerModule.createDocument(app, options);
  doc.components ??= {};
  doc.components.schemas ??= {};
  doc.components.schemas.ApiError = {
    type: 'object',
    required: ['code', 'message', 'requestId'],
    properties: {
      code: { type: 'string' },
      message: { type: 'string' },
      requestId: { type: 'string', format: 'uuid' },
    },
  };
  for (const [path, route] of Object.entries(doc.paths)) {
    if (!route.get) continue;
    const codes: Record<string, string> = {
      '429': 'Límite técnico',
      '500': 'Error interno',
    };
    if (path.endsWith('session')) codes['401'] = 'Identidad inválida';
    if (!path.endsWith('live')) codes['503'] = 'Dependencia indisponible';
    for (const [status, description] of Object.entries(codes))
      route.get.responses[status] = {
        description,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiError' },
          },
        },
      };
    for (const response of Object.values(route.get.responses)) {
      if (response && !('$ref' in response))
        response.headers = {
          'X-Request-Id': {
            description: 'Correlación de operación',
            schema: { type: 'string', format: 'uuid' },
          },
        };
    }
  }
  return doc;
}
