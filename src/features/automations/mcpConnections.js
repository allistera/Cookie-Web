import { AUTOMATIONS_API_URL } from '../../lib/apiWorkers'
import { authHeaders } from '../../lib/authHeaders'
import { jsonRequest } from '../../lib/jsonRequest'

// A person's connections to the MCP servers on Automations > Connections,
// served by the cookie-web-automations Worker. The Worker keeps what a
// connection is made of (tokens, the OAuth client); the browser is told only
// whether there is one and which tools the server offers.
//
// The connection page takes these through inject() under MCP_CONNECTIONS, so
// a test can provide a stand-in.
export const MCP_CONNECTIONS = 'mcpConnections'

async function request(method, path, body) {
  const headers = await authHeaders(
    body === undefined ? {} : { 'Content-Type': 'application/json' },
  )
  return jsonRequest(`${AUTOMATIONS_API_URL}${path}`, { method, headers, body })
}

// Which servers the person is connected to: [{ server, name, connected }].
// Nothing is asked of the servers themselves.
async function listConnections() {
  const { connections } = await request('GET', '/mcp-connections')
  return connections ?? []
}

// { server, name, url, configured, auth: 'oauth' | 'token' | 'none',
//   connected, connectedAt, tools: [{ name, title, description, readOnly }] |
//   null, toolsError }
async function readConnection(server) {
  const { connection } = await request(
    'GET',
    `/mcp-connections?server=${encodeURIComponent(server)}`,
  )
  return connection
}

// The address to send the person to, to sign in at the server.
async function startSignIn(server) {
  const { authorizationUrl } = await request('POST', '/mcp-connections/oauth/start', { server })
  return authorizationUrl
}

// What a sign-in came back with; resolves the server it was for.
async function finishSignIn(state, code) {
  const { server } = await request('POST', '/mcp-connections/oauth/finish', { state, code })
  return server
}

async function saveConnectionToken(server, token) {
  const { connection } = await request('PUT', '/mcp-connections', { server, token })
  return connection
}

function deleteConnection(server) {
  return request('DELETE', '/mcp-connections', { server })
}

async function addCustomServer({ name, url }) {
  const { connection } = await request('POST', '/mcp-connections/custom', { name, url })
  return connection
}

function removeCustomServer(server) {
  return request('DELETE', '/mcp-connections/custom', { server })
}

export const mcpConnections = {
  listConnections,
  readConnection,
  startSignIn,
  finishSignIn,
  saveConnectionToken,
  deleteConnection,
  addCustomServer,
  removeCustomServer,
}
