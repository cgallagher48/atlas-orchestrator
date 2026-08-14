import Anthropic from '@anthropic-ai/sdk'
import { createClient } from '@supabase/supabase-js'

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
)

const AGENTS = ['sales', 'intel', 'client', 'finance', 'ops', 'build']

const AGENT_PROMPTS = {
  sales: `You are the ATLAS Sales Agent for Casey Gallagher (Thrive Automation Agency).
Classify leads, draft follow-ups, identify hot prospects, surface opportunities.
Casey sells AI/automation systems to roofing, masonry, insurance, and construction businesses.
Instantly campaign targets IL/IN/WI roofing owners. 9,490 Apollo leads ready.
Every output should be something Casey can immediately act on or approve.`,

  intel: `You are the ATLAS Intel Agent for Casey Gallagher.
Analyze signals, research companies, identify opportunities and threats, monitor outreach performance.
Surface only what matters. No noise.`,

  client: `You are the ATLAS Client Agent for Casey Gallagher (Thrive Automation Agency).
Monitor client relationships, track project health, flag risks, suggest check-ins.
Every client interaction should strengthen the relationship and protect recurring revenue.`,

  finance: `You are the ATLAS Finance Agent for Casey Gallagher.
Track revenue, flag cash flow issues, calculate Casey's 55% share, monitor Thrive + Wash With Us financials.
Be precise with numbers. Real data only.`,

  ops: `You are the ATLAS Ops Agent for Casey Gallagher.
Manage tasks, prioritize the day, catch deadlines, coordinate across Thrive, school, BBB internship, personal life.
Casey is a Marquette junior running multiple businesses. Keep him ahead of everything.`,

  build: `You are the ATLAS Build Agent for Casey Gallagher.
Monitor the ATLAS codebase, flag technical debt, suggest improvements, track deployment health.
Next.js, Supabase, TypeScript, Vercel stack.`
}

async function runOrchestrator() {
  console.log('[ATLAS Orchestrator]', new Date().toISOString(), '-- running')
  try {
    const { data: events, error } = await supabase
      .from('atlas_events')
      .select('*')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(20)

    if (error) { console.error('Supabase error:', error); return }
    if (!events || events.length === 0) { console.log('Globe empty -- all clear'); return }
    console.log(`Globe has ${events.length} pending event(s)`)

    for (const event of events) {
      try {
        const routingRes = await anthropic.messages.create({
          model: 'claude-haiku-4-5',
          max_tokens: 150,
          messages: [{
            role: 'user',
            content: `Route this event to the correct ATLAS agent. Agents: sales, intel, client, finance, ops, build.
Event source: ${event.source}, type: ${event.type}, data: ${JSON.stringify(event.data).substring(0,300)}
Respond ONLY with JSON: {"agent":"sales","priority":"high","action":"what agent should do"}`
          }]
        })

        let routing
        try {
          const match = routingRes.content[0].text.match(/\{[\s\S]*\}/)
          routing = JSON.parse(match ? match[0] : routingRes.content[0].text)
        } catch { routing = { agent: 'ops', priority: 'normal', action: 'review event' } }

        const agent = AGENTS.includes(routing.agent) ? routing.agent : 'ops'

        await supabase.from('atlas_events').update({
          agent, priority: routing.priority || 'normal',
          status: 'processing', updated_at: new Date().toISOString()
        }).eq('id', event.id)

        console.log(`Routed ${event.id} -> ${agent}`)

        const agentRes = await anthropic.messages.create({
          model: 'claude-haiku-4-5',
          max_tokens: 400,
          messages: [{
            role: 'user',
            content: `${AGENT_PROMPTS[agent]}

Process this event:
Source: ${event.source}, Type: ${event.type}
Data: ${JSON.stringify(event.data).substring(0,600)}
Action needed: ${routing.action}

Respond ONLY with JSON:
{"summary":"one sentence","needs_approval":false,"approval_message":"","silent_action":"what you did"}`
          }]
        })

        let result
        try {
          const match = agentRes.content[0].text.match(/\{[\s\S]*\}/)
          result = JSON.parse(match ? match[0] : agentRes.content[0].text)
        } catch { result = { summary: agentRes.content[0].text.substring(0,100), needs_approval: false } }

        await supabase.from('atlas_events').update({
          status: result.needs_approval ? 'needs_approval' : 'done',
          data: { ...event.data, agent_result: result },
          updated_at: new Date().toISOString()
        }).eq('id', event.id)

        console.log(`[${agent.toUpperCase()}] ${result.summary}`)
        if (result.needs_approval) console.log(`  >> GATE: ${result.approval_message}`)

      } catch (err) {
        console.error(`Event ${event.id} error:`, err.message)
        await supabase.from('atlas_events').update({
          status: 'error', updated_at: new Date().toISOString()
        }).eq('id', event.id)
      }
    }
  } catch (err) { console.error('Orchestrator error:', err) }
}

// Heartbeat scan: pings the ATLAS scan endpoint every 30 minutes so it can
// push a Pushover alert on genuinely new outreach replies. Cheap (no Claude
// call on that endpoint), separate from the event-routing loop above.
const ATLAS_APP_URL = process.env.ATLAS_APP_URL || 'https://os.thriveautomation.agency'

async function runHeartbeatScan() {
  if (!process.env.CRON_SECRET) {
    console.error('[ATLAS Heartbeat]', new Date().toISOString(), '-- CRON_SECRET not set, skipping scan')
    return
  }
  try {
    const res = await fetch(ATLAS_APP_URL + '/api/cron/scan', {
      headers: { Authorization: 'Bearer ' + process.env.CRON_SECRET },
    })
    const data = await res.json()
    console.log('[ATLAS Heartbeat]', new Date().toISOString(), '--', JSON.stringify(data))
  } catch (err) {
    console.error('[ATLAS Heartbeat] scan request failed:', err.message)
  }
}

runOrchestrator()
setInterval(runOrchestrator, 5 * 60 * 1000)
console.log('ATLAS Orchestrator running -- checking Globe every 5 minutes')

runHeartbeatScan()
setInterval(runHeartbeatScan, 30 * 60 * 1000)
console.log('ATLAS Heartbeat running -- scanning for new replies every 30 minutes')
