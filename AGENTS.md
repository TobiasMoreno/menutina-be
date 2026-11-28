# Backend

Aplican las instrucciones raíz. Cada módulo tiene sólo las capas que necesita. Reservar las comprobaciones de autorización de negocio al caso de uso. Toda ruta nueva es privada por defecto y necesita DTOs OpenAPI explícitos. Para un cambio de contrato ejecutar pnpm api:export y entregar el JSON al cliente. No usar make-public sobre recursos de usuario. Ver README para comandos reales.
