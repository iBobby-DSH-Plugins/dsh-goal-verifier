import assert from 'node:assert/strict'

/** Exercise admitted owner handlers directly. HTTP routing has a separate real-server test. */
export function provideOwnerRoutes(ctx) {
  const routes = new Map()
  const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  ctx.provide('webServer', {
    register(route) {
      assert.equal(route.kind, 'exact')
      assert.equal(route.auth, 'required')
      assert.ok(!routes.has(route.path))
      routes.set(route.path, {
        handler(req, res) {
          req.method ??= 'GET'
          return route.handler(req, res, owner)
        },
      })
      return () => routes.delete(route.path)
    },
  })
  return routes
}
