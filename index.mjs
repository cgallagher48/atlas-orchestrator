import Anthropic from '@anthropic-ai/sdk'
import { createClient } from '@supabase/supabase-js'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || ''
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || ''

console.log('SUPABASE_URL:', SUPABASE_URL ? 'found' : 'MISSING')
console.log('SUPABASE_KEY:', SUPABASE_KEY ? 'found' : 'MISSING')
console.log('ANTHROPIC_KEY:', ANTHROPIC_KEY ? 'found' : 'MISSING')

if (!SUPABASE_URL || !SUPABASE_KEY || !ANTHROPIC_KEY) {
  console.error('Missing required environment variables. Check Railway Variables tab.')
  process.exit(1)
}

const anthropic = new Anthropic({ apiKey: ANTHROPIC_KEY })
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY)

const AGENTS = ['sales', 'intel', 'client', 'finance', 'ops', 'build']

const AGENT_PROMPTS = {
  sales: `You are the ATLAS Sales Agent for Casey Gallagher (Thrive Automation Agency). Classify leads, draft follow-ups, identify hot prospects. Casey sells AI/automation to roofing, masonry, insurance, construction businesses.`,
  intel: `You are the ATLAS Intel Agent. Analyze signals, research companies, identify opportunities. Surface only what matters.`,
  client: `You are the ATLAS Client Agent. Monitor client relationships, track project health, flag risks.`,
  finance: `You are the ATLAS Finance Agent. Track revenue, flag cash flow issues, monitor Thrive financials.`,
  ops: `You are the ATLAS Ops Agent. Manage tasks, prioritize the day, catch deadlines across Thrive, school, BBB, personal.`,
  build: `You are the ATLAS Build Agent. Monitor the ATLAS codebase, flag issues, track deployment health.`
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

        const agentRes = await anthropic.messages.create({
          model: 'claude-haiku-4-5',
          max_tokens: 400,
          messages: [{
            role: 'user',
            content: `${AGENT_PROMPTS[agent]}
Process: source=${event.source}, type=${event.type}, data=${JSON.stringify(event.data).substring(0,400)}
Action: ${routing.action}
Respond ONLY with JSON: {"summary":"one sentence","needs_approval":false,"approval_message":"","silent_action":"what you did"}`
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

      } catch (err) {
        console.error(`Event error:`, err.message)
        await supabase.from('atlas_events').update({ status: 'error', updated_at: new Date().toISOString() }).eq('id', event.id)
      }
    }
  } catch (err) { console.error('Orchestrator error:', err) }
}

runOrchestrator()
setInterval(runOrchestrator, 5 * 60 * 1000)
console.log('ATLAS Orchestrator running -- checking Globe every 5 minutes')
