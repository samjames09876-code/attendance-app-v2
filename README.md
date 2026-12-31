# attendance-app-v2
# Hanumant Logistics Attendance

A secure Node.js attendance application with:

- Server-side authentication with bcrypt and HTTP-only JWT cookies
- Server-authoritative role checks and geofence calculations
- SQLite persistence
- Configurable face-match provider
- Audit records
- Responsive, accessible attendance and administration views

## Requirements

- Node.js 22.5 or newer
- A face-match provider that accepts a JSON payload and returns `{ "verified": true }`

## Configuration

Set these environment variables before starting:

```bash
export JWT_SECRET="$(openssl rand -hex 32)"
export ADMIN_PASSWORD="use-a-long-unique-password"
export ADMIN_LOGIN_ID="SAM-ADMIN"
export APP_TZ="Asia/Kolkata"
export FACE_MATCH_WEBHOOK_URL="https://your-provider.example/match"
export FACE_MATCH_API_KEY="provider-secret"
export PORT="3000"
```

`ADMIN_PASSWORD`, `JWT_SECRET`, and a configured face-match provider are required for authentication or check-in.

## Run

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## Tests

```bash
npm test
```

## Face matching contract

The server sends this request to `FACE_MATCH_WEBHOOK_URL`:

```json
{
  "referencePhoto": "data:image/jpeg;base64,...",
  "livePhoto": "data:image/jpeg;base64,..."
}
```

The provider must authenticate with `FACE_MATCH_API_KEY` and return HTTP 200 with
`{"verified": true}` only for a successful match.

The checkbox and math challenge are not substitutes for a real liveness/face provider.