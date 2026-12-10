# Permanent Coach opportunity URL

The existing Website server handles https://www.patch.app/coach-opportunity/ and https://www.patch.app/coach-opportunity as HTTP 302 redirects before static files or the SPA fallback. GET and HEAD use the same destination and headers.

## Server configuration

Set **`COACH_LINKEDIN_JOB_URL`** in the **existing Patch Website service's server environment**. For local development, it belongs in Website's untracked `.env`, loaded by `npm run dev`. Never put it in a `VITE_` variable, Patch OS, an iPhone setting, or a new service. `server.js` already copies the server environment into `runtimeEnv`; the recruitment runtime mounts the redirect using that environment.

Supported format: `https://www.linkedin.com/jobs/view/<numeric-job-id>/`, with the final slash optional. Only the exact lowercase hostname `www.linkedin.com`, HTTPS, and a numeric job ID are accepted. No explicit port, credentials, query string, fragment, shortened URL, slug, other LinkedIn hostname or non-job path is supported. Remove LinkedIn share tracking and use the canonical job-detail URL. Surrounding whitespace is trimmed; malformed/unsupported values use the fallback rather than preventing startup.

Patrick can replace the destination by changing this one Website environment value to the verified current job URL, then **restarting or redeploying the existing Website process** so it reads the new value. An environment-variable edit alone does not update a running process. No Patch OS deployment or iPhone build is needed for subsequent destination changes.

To restore the fallback, remove the variable or set it to an empty value, then restart/redeploy the Website process. Missing, blank or invalid configuration redirects to Patch's LinkedIn page, https://www.linkedin.com/company/patchapp/, with HTTP 302. Patrick selected this default on 10 December 2026. Application intake and invitation validation are unchanged; the copied message retains https://www.patch.app/application/ as its separate direct application link.

No actual job URL has been supplied or configured by this implementation. Production configuration and deployment require separate approval. There is no LinkedIn API, tracking, budget enforcement or expiry monitor.

## Verify after an approved Website deployment/configuration change

Use HTTP checks without following redirects:

```sh
curl -sS -I 'https://www.patch.app/coach-opportunity/'
curl -sS -D - -o /dev/null 'https://www.patch.app/coach-opportunity'
```

Both must report `302` and `Location` equal to the configured canonical LinkedIn job URL, or https://www.linkedin.com/company/patchapp/ for the fallback. Both responses must include:

```http
Cache-Control: no-store, no-cache, max-age=0, must-revalidate
Pragma: no-cache
Expires: 0
```

Query parameters, request headers, request bodies and path suffixes cannot select the destination. Personal invitation codes are never appended to LinkedIn URLs. A redirect visit creates no application, attribution or credit. Attribution continues only when an applicant enters the Coach's personal code in the existing Patch application form.

## Release order and app limitation

Deploy and verify the Website redirect **before** an approved app release distributes the revised message. Until a job is configured, the redirect uses Patch's LinkedIn page. The revised copied message requires one initial updated native app bundle; no native archive, upload or distribution is part of this local implementation.

Existing installed bundles keep their old message until updated. Messages already shared **with** the permanent URL use its current Website destination after future configuration changes. Older messages **without** that URL are not rewritten. Keep https://www.patch.app/application/ in the message as the direct application link. The retired https://www.patch.app/coach-application/ route remains a 404.
