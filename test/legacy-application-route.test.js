import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { mountLegacyApplicationRedirect } from '../server/legacy-application-route.js';

test('legacy application links redirect permanently to the exact Coach application URL', async t => {
  const app = express();
  mountLegacyApplicationRedirect(app);
  app.use((_req, res) => res.status(200).send('Existing Website route'));

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (path, method = 'GET') => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, redirect: 'manual',
  });

  for (const path of ['/application', '/application/']) {
    for (const method of ['GET', 'HEAD']) {
      for (const query of ['', '?url=https%3A%2F%2Fexample.invalid&invitationCode=C045']) {
        const response = await request(path + query, method);
        assert.equal(response.status, 301);
        assert.equal(response.headers.get('location'), 'https://www.patch.app/coach-application/');
        assert.equal(response.headers.get('set-cookie'), null);
        if (method === 'HEAD') assert.equal(await response.text(), '');
      }
    }
  }

  for (const path of ['/', '/application/extra', '/coach-application/', '/coach-registration/', '/api/recruitment/status']) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('location'), null);
    assert.equal(await response.text(), 'Existing Website route');
  }
  assert.equal((await request('/application', 'POST')).headers.get('location'), null);
});
