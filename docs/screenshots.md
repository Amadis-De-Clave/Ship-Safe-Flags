# Local setup and demo screenshots

These screenshots show a local ShipSafe Flags setup and a simulated checkout demo.
Account details and local file paths have been obscured.

## Starting the services

Docker Compose stack:

![Docker Desktop showing the ShipSafe Flags Compose stack](screenshots/compose-stack.png)

PostgreSQL, Keycloak, API, and web services:

![Docker Desktop showing the services and Keycloak startup logs](screenshots/compose-services.png)

## Local Keycloak setup

Keycloak admin console:

![Keycloak admin console](screenshots/keycloak-admin.png)

User creation and account details:

![Keycloak user creation form with account details obscured](screenshots/keycloak-user-creation.png)

![Keycloak user details with identifying information obscured](screenshots/keycloak-user-details.png)

Credential and role configuration:

![Keycloak credentials page](screenshots/keycloak-credentials.png)

![The shipsafe-api admin role assigned to the user](screenshots/keycloak-role.png)

Sign-in screen:

![Keycloak sign-in screen](screenshots/keycloak-sign-in.png)

## Feature flag and checkout demo

Creating the `new-checkout` flag:

![New checkout feature flag in the admin interface](screenshots/flag-created.png)

Configuring an allowlist and country rule:

![Feature flag targeting settings](screenshots/flag-targeting.png)

The demo shows express checkout for the allowlisted simulated customer and
standard checkout for the other customer:

![Checkout demo with express and standard checkout](screenshots/checkout-targeted.png)

After disabling the development environment, both customers see standard checkout:

![Checkout demo with standard checkout for both customers](screenshots/checkout-disabled.png)
