# Setting up Zander

The setup guide lives on the documentation site:

- **[Installation](https://anchorlight.dev/docs/products/zander/installation)** — prerequisites, `.env`, database and first run
- **[Configuration](https://anchorlight.dev/docs/products/zander/configuration)** — environment variables, Dashboard → Settings and Modules
- **[Setup guide](https://anchorlight.dev/docs/products/zander/admin/setup)** — the full walkthrough, including the Discord bot and API keys
- **[Upgrading](https://anchorlight.dev/docs/products/zander/upgrading)**

Quick start for local development:

```bash
cp .env.example .env   # fill in DATABASE_URL, sessionCookieSecret, Discord keys
npm run build          # install, run migrations, generate the Prisma client
npm run dev            # http://localhost:3000
```

## Docker

You need Docker Compose 2.20 or newer.

```bash
cp .env.example .env
docker compose up -d --build     # http://localhost:8080
docker compose logs -f web
```

Database migrations run each time the container starts. If one fails, the site does not start: check the logs. Back up the database before updating.

**Running the database in Docker too.** Add these to `.env`, with a password of your own (letters and numbers only, so it needs no escaping in the URL):

```bash
MYSQL_PASSWORD=choose-a-password
DATABASE_URL=mysql://zander:choose-a-password@db:3306/zander
```

Then start with `docker compose --profile db up -d --build`. The data is kept in the `db-data` volume; `docker compose down -v` deletes it. LuckPerms, LiteBans and QuickShop keep their own databases.

**Things to know**

- Inside a container, `localhost` is the container itself. To reach a database on the same machine, use `host.docker.internal`.
- The site also calls its own API at `siteAddress`, so that address must work from inside the container. If you change `PORT`, change `siteAddress` to match.
- `.env` is never copied into the image. After changing it, run `docker compose up -d` again.
- To show the commit in the footer, build with `GIT_COMMIT=$(git rev-parse HEAD) docker compose up -d --build`.
