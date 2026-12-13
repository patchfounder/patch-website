import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { coachOpportunityDestination, mountCoachOpportunityRoute } from '../server/coach-opportunity.js';

const company = 'https://www.linkedin.com/company/patchapp/';
const job = 'https://www.linkedin.com/jobs/view/1234567890/';

test('only canonical HTTPS LinkedIn job IDs can replace the company fallback', () => {
  assert.equal(coachOpportunityDestination(' ' + job + ' '), job);
  assert.equal(coachOpportunityDestination(job.slice(0, -1)), job.slice(0, -1));
  for (const invalid of [
    undefined, null, '', ' ', 'not a URL', 'http://www.linkedin.com/jobs/view/1/',
    'https://www.linkedin.com.example.invalid/jobs/view/1/', 'https://www.linkedin.com:443/jobs/view/1/',
    'https://www.linkedin.com/in/123/', 'https://www.linkedin.com/jobs/view/slug/',
    job + 'more', job + '?tracking=1', job + '#fragment',
  ]) assert.equal(coachOpportunityDestination(invalid), company);
});

test('GET and HEAD redirect before the SPA without forwarding any visitor details', async t => {
  for (const [setting, expected] of [[undefined, company], ['bad', company], [job, job]]) {
    const app = express();
    const env = { COACH_LINKEDIN_JOB_URL: setting };
    mountCoachOpportunityRoute(app, { env });
    env.COACH_LINKEDIN_JOB_URL = 'https://www.linkedin.com/jobs/view/999/';
    app.use((_req, res) => res.status(200).send('existing site'));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const request = (path, method) => fetch('http://127.0.0.1:' + server.address().port + path,
      { method, redirect: 'manual' });
    for (const path of ['/coach-opportunity', '/coach-opportunity/']) {
      for (const method of ['GET', 'HEAD']) {
        for (const query of ['', '?url=https%3A%2F%2Fexample.invalid&invitationCode=synthetic']) {
          const response = await request(path + query, method);
          assert.equal(response.status, 302);
          assert.equal(response.headers.get('location'), expected);
          assert.match(response.headers.get('cache-control'), /no-store/);
          assert.equal(response.headers.get('pragma'), 'no-cache');
          assert.equal(response.headers.get('expires'), '0');
          assert.equal(response.headers.get('set-cookie'), null);
          if (method === 'HEAD') assert.equal(await response.text(), '');
        }
      }
    }
    for (const path of ['/', '/application/', '/coach-application/', '/coach-opportunity/extra']) {
      assert.equal(await (await request(path, 'GET')).text(), 'existing site');
    }
    assert.equal((await request('/coach-opportunity/', 'POST')).headers.get('location'), null);
  }
});
