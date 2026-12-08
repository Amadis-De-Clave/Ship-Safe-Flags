# Local data persistence and recovery

This guide is for the local Docker Compose setup, using Windows PowerShell. It
backs up flags, environment configurations, and their audit history from
PostgreSQL. It does **not** back up Keycloak users, passwords, roles, or its
volume. Keycloak uses a separate volume; keep it intact. `keycloak/realm.json`
is a setup template, not a backup of users you created.

The local database now uses the named `postgres-data` volume. It survives normal
container recreation, but it is not a backup: deleting the volume, Docker data,
or your computer's files can still destroy data. Keep backup files in a private
location outside the repository. They contain potentially sensitive flag
settings and audit records. Never commit or share them.

## Important: existing installations

**Before running `docker compose up` with the new configuration**, back up the
old database and test the backup using the steps below. The old PostgreSQL image
uses an anonymous volume; adding the named volume causes Compose to recreate
the container with a **new, empty database**. It does not automatically move
your flags. Simply pulling the code does not perform the migration.

If you already ran `docker compose up` and your flags are missing, **stop here**.
Do not delete containers or volumes. Find and preserve the original anonymous
volume before attempting recovery; the new database is not proof the old data
is gone. If the original container and volume were removed, recovery requires
an existing backup.

## 1. Prepare and back up

Open PowerShell in your existing `Ship-Safe-Flags` folder, with Docker Desktop
running. Use the same Compose project and folder you used for the stack. Do not
replace your existing `.env`. Run each block in order in the **same PowerShell
window**. If a command reports an error, stop; do not continue to recreation or
restore. The error checks below are necessary because native Docker commands do
not automatically stop PowerShell on failure.

Stop API writes while taking the backup. Leave it stopped until the migration is
finished; do not edit flags in the meantime.

```powershell
docker compose stop api
if ($LASTEXITCODE -ne 0) { throw "Could not stop the API." }
$db = docker compose ps --all --quiet postgres
if ($LASTEXITCODE -ne 0 -or @($db).Count -ne 1 -or -not $db) { throw "Could not identify exactly one existing PostgreSQL container. Stop and investigate." }
docker start $db
if ($LASTEXITCODE -ne 0) { throw "Could not start the existing database container." }
docker exec $db pg_isready -U shipsafe -d shipsafe
if ($LASTEXITCODE -ne 0) { throw "Database is not ready; wait and retry this check." }
```

`docker start` starts the existing container without recreating it. If the
container no longer exists, do not create a replacement and assume it contains
the old data.

Create a timestamped backup outside the repository. The archive is produced
inside the container and copied as a binary file; this avoids PowerShell text
redirection changing the backup. Do not use this sample path for secrets in Git.

```powershell
$backupDir = Join-Path $HOME "ShipSafe-Backups"
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$backup = Join-Path $backupDir ("shipsafe-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".dump")
if (Test-Path $backup) { throw "Backup file already exists; choose a different name." }
docker exec $db pg_dump -U shipsafe -d shipsafe -Fc -f /tmp/shipsafe-backup.dump
if ($LASTEXITCODE -ne 0) { throw "Backup failed." }
docker exec $db pg_restore --list /tmp/shipsafe-backup.dump
if ($LASTEXITCODE -ne 0) { throw "Backup archive cannot be read." }
docker cp "${db}:/tmp/shipsafe-backup.dump" $backup
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $backup) -or (Get-Item $backup).Length -eq 0) { throw "Backup copy failed." }
Write-Host "Backup saved to $backup"
```

## 2. Restore drill in a separate database

This creates a temporary database **in the same PostgreSQL container**, not a
replacement for `shipsafe`. It does not change the live flag database. The name
must not already exist; if `createdb` fails, stop and investigate rather than
deleting an existing database. The following commands restore the actual copied
backup file, not just the temporary file created by `pg_dump`.

```powershell
docker cp $backup "${db}:/tmp/shipsafe-drill.dump"
if ($LASTEXITCODE -ne 0) { throw "Could not copy backup into container." }
docker exec $db createdb -U shipsafe shipsafe_restore_drill
if ($LASTEXITCODE -ne 0) { throw "Could not create drill database; it may already exist." }
docker exec $db pg_restore -U shipsafe -d shipsafe_restore_drill --exit-on-error --no-owner --no-acl /tmp/shipsafe-drill.dump
if ($LASTEXITCODE -ne 0) { throw "Drill restore failed. Stop and investigate." }
```

Compare these results from the original and the drill database. The first query
shows counts; the others show every flag, configuration, and audit record.
They should match, including empty results if you have not created any flags.
Review the output privately: it contains data.

```powershell
$checks = @(
  "SELECT 'flags' AS item, count(*) FROM flags UNION ALL SELECT 'configs', count(*) FROM flag_environment_configs UNION ALL SELECT 'audit', count(*) FROM flag_environment_audit ORDER BY item;",
  "SELECT * FROM flags ORDER BY key;",
  "SELECT * FROM flag_environment_configs ORDER BY flag_key, environment;",
  "SELECT * FROM flag_environment_audit ORDER BY id;"
)
foreach ($query in $checks) {
  Write-Host "`nOriginal:"
  docker exec $db psql -X -v ON_ERROR_STOP=1 -U shipsafe -d shipsafe -c $query
  if ($LASTEXITCODE -ne 0) { throw "Original database check failed." }
  Write-Host "Drill:"
  docker exec $db psql -X -v ON_ERROR_STOP=1 -U shipsafe -d shipsafe_restore_drill -c $query
  if ($LASTEXITCODE -ne 0) { throw "Drill database check failed." }
}
```

Only continue when the results match. The drill database remains available for
inspection. To remove **only this drill database** after checking it, run:

```powershell
docker exec $db dropdb -U shipsafe shipsafe_restore_drill
if ($LASTEXITCODE -ne 0) { throw "Could not remove the drill database." }
```

## 3. Migrate an existing installation to the named volume

For an existing installation using the old Compose configuration, complete the
backup and drill above first. Then update your checkout to the merged version.
If you have not pulled the changes yet, run `git pull` and check for errors
before continuing. Do not overwrite `.env`. Ensure the API remains stopped, and
no other client is writing to the database.

```powershell
docker compose up -d postgres
if ($LASTEXITCODE -ne 0) { throw "Could not start the new PostgreSQL container." }
$newDb = docker compose ps --all --quiet postgres
if ($LASTEXITCODE -ne 0 -or @($newDb).Count -ne 1 -or -not $newDb -or $newDb -eq $db) { throw "Expected a new PostgreSQL container. Stop and investigate." }
docker exec $newDb pg_isready -U shipsafe -d shipsafe
if ($LASTEXITCODE -ne 0) { throw "New database is not ready; wait and retry this check." }
```

Check that the destination is empty. The query must print `0`; **do not restore**
if it prints any other number. Restoring into an existing database can conflict
with or change its data. Stop and investigate instead.

```powershell
$objects = docker exec $newDb psql -X -v ON_ERROR_STOP=1 -U shipsafe -d shipsafe -Atc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f');"
if ($LASTEXITCODE -ne 0 -or $objects -ne "0") { throw "Destination is not empty or could not be checked. Stop." }
docker cp $backup "${newDb}:/tmp/shipsafe-restore.dump"
if ($LASTEXITCODE -ne 0) { throw "Could not copy backup to the new container." }
docker exec $newDb pg_restore -U shipsafe -d shipsafe --exit-on-error --no-owner --no-acl /tmp/shipsafe-restore.dump
if ($LASTEXITCODE -ne 0) { throw "Restore failed. Leave the API stopped and investigate; do not rerun into the partially restored database." }
```

Compare the restored database against the drill results above, or repeat the
drill against the new container and compare again. Once the counts, configs, and
history match, start the remaining services and sign in:

```powershell
docker compose up --build -d
if ($LASTEXITCODE -ne 0) { throw "Could not start the application." }
```

Confirm your flags, versions, history, and checkout decisions in the UI. Keep
the backup even after verification. The API migration creates missing tables
but does not recreate lost flag data.

## 4. Future backups and recovery

For routine backups, repeat sections 1 and 2, then restart the API with
`docker compose up -d api`. The drill database is separate from the live data.
To recover after loss, restore a verified archive only into a **new, empty**
PostgreSQL database, following the empty-destination and restore checks above.
Do not restore over a database containing data you want to keep. This is a local
exercise, not a production disaster-recovery plan.

Avoid `docker compose down -v`, `docker volume rm`, or Docker cleanup commands
that delete volumes unless you explicitly intend to delete the data. A normal
`docker compose down` does not remove named volumes by default.
