# Menutina API

Fundación de un monolito NestJS. Node 22.23.5, pnpm 10.34.9 y Docker en modo Linux. Si pnpm no está disponible, instalar esa versión o usar `npx --yes pnpm@10.34.9` como lanzador. Cada comando se ejecuta desde este repositorio. Para Windows usar PowerShell.

```powershell
pnpm install --frozen-lockfile
Copy-Item .env.example .env
pnpm local:start
pnpm db:deploy
pnpm db:seed
pnpm dev
```

Copiar .env sólo en una instalación nueva. Supabase CLI administra PostgreSQL, Auth, Storage y gateway en una red Docker de Menutina publicada en loopback. Puerto 55431 para gateway y 55432 para base. La primera descarga de imágenes requiere espacio y conexión. `pnpm local:status` comprueba el stack y `pnpm local:stop` lo detiene conservando los datos. Mantener .local para reutilizar la configuración y firma asimétrica del proyecto. Evitar db reset y stop con opciones de borrado.

API bajo http://127.0.0.1:4100/api/v1. GET health/live informa vida del proceso y health/ready comprueba app.users y app.shopping_categories con Prisma. GET session requiere bearer Google firmado por el issuer de Supabase con audience authenticated: sólo devuelve la identidad. POST admission consume la invitación vigente del email verificado por Google y crea el usuario local. El resto de las rutas exige persona admitida; /admin/* exige rol ADMIN. Módulos: auth, invitations, users (perfil, exportación y eliminación), preferences, nutrition, catalog (taxonomías), ingredients (alias, grafo de derivados, evidencia y composición exacta) recipes (versiones privadas, favoritos, revisión editorial e imágenes) y planning (elegibilidad, puntaje, propuestas idempotentes, activación única, edición con revisión, revalidación y copias), con domain/application/infrastructure/presentation según haga falta. Contrato completo en docs/API.md. Para ver Swagger desde desarrollo iniciar con NODE_ENV=development. El JSON distribuible está en openapi/openapi.json. Los mensajes de error incluyen requestId.

El módulo shopping proyecta la lista desde las comidas compatibles del plan, guarda compras parciales y exporta texto y PDF con los mismos filtros. Después de actualizar el código, ejecutá `pnpm db:deploy` antes de iniciar la API.

## Configurar OAuth posteriormente

Definir GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET en .env cuando se disponga de ellos. En el cliente web de Google registrar http://127.0.0.1:55431/auth/v1/callback. Volver a iniciar el stack propio con local:stop / local:start para aplicar la configuración. El wrapper crea config.toml desde la plantilla y activa únicamente Google si están los dos valores. La prueba de JWT usa una identidad sintética efímera firmada localmente con la clave de este proyecto. La prueba Google de punta a punta es F2. [Guía del proveedor](https://supabase.com/docs/guides/auth/social-login/auth-google)

## Verificar y empaquetar

```sh
pnpm format:check
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm api:check
pnpm db:check
pnpm test:integration
pnpm auth:check
pnpm storage:check
docker build -t menutina-be:local .
```

db:check requiere base migrada. test:integration crea, migra y siembra la base de TEST_DATABASE_URL, que debe terminar en _test, y usa un doble de Auth admin. auth:check requiere stack y API levantados: verifica JWKS y la API administrativa real con identidades efímeras. Operación: `pnpm invite -- --email … --role ADMIN` crea invitaciones desde la base y `pnpm accounts:purge` reintenta purgas de Auth pendientes. db:seed incorpora rubros, alérgenos y grupos sin pisar etiquetas existentes, y el catálogo de desarrollo de alimentos (alias, alérgenos, alimentación y componentes) con upsert por ID que sólo actualiza filas nunca editadas (revision 1). No siembra recetas. db:check comprueba rubros, privilegios, cantidad de migraciones y que las claves de búsqueda coincidan con la normalización del dominio. storage:check usa el Supabase Storage local con la clave secreta: crea el bucket privado recipe-images si falta y prueba subida, lectura y borrado. Las imágenes se procesan con sharp (Apache-2.0, libvips LGPL-3.0 enlazada dinámicamente) desde binarios precompilados, sin scripts de instalación. Repetir migrate deploy y seed es seguro. Para cambios de contrato ejecutar pnpm api:export, revisar el diff y distribuir el archivo al consumidor. JWKS se deriva del issuer, con timeout, lista de algoritmos cerrada y caché rotativa de jose.

Variables en .env.example. HOST para binding explícito, por defecto loopback. La imagen usa 0.0.0.0 dentro del contenedor, puerto 4100 y usuario node. Conectar a una base alcanzable desde ese contenedor, configurar issuer/origin externos coherentes y ejecutar migraciones desde etapa build antes del tráfico. No incluir el archivo .env en la imagen. El pipeline sólo verifica; no publica.
