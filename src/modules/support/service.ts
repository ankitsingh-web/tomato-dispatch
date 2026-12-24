import type { TrackingContext } from '../tracking/context.ts';
import { orderContext } from '../tracking/context.ts';
import type { Principal } from '../auth/auth.ts';
import { env } from '../../config/env.ts';

export function classifyDelay(data:TrackingContext,now=Date.now()){
  if(data.status==='DELIVERED'||data.status==='CANCELLED')return 'NOT_ACTIVE';
  if(data.payment_status==='PENDING')return 'PAYMENT_PENDING';
  if(data.status==='PLACED')return 'AWAITING_RESTAURANT';
  if(data.status==='ACCEPTED')return now-new Date(data.created_at).getTime()>20*60000?'RESTAURANT_PREPARATION_DELAY':'PREPARING';
  if(!data.rider_id)return 'AWAITING_RIDER';
  if(!data.rider_location)return 'RIDER_OFFLINE';
  if(data.status==='PICKED_UP')return 'IN_TRANSIT';
  return 'RIDER_EN_ROUTE_TO_RESTAURANT';
}
const reasons:Record<string,string>={
  NOT_ACTIVE:'The order is no longer active.',
  PAYMENT_PENDING:'Payment has not been confirmed.',
  AWAITING_RESTAURANT:'The restaurant has not accepted the order yet.',
  RESTAURANT_PREPARATION_DELAY:'The restaurant is preparing the order and the order was placed more than 20 minutes ago.',
  PREPARING:'The restaurant is preparing the food.',
  AWAITING_RIDER:'The food is ready and dispatch is looking for an available rider.',
  RIDER_OFFLINE:'The assigned rider has not sent a location update in the last minute.',
  IN_TRANSIT:'The assigned rider has picked up the order and is in transit.',
  RIDER_EN_ROUTE_TO_RESTAURANT:'A rider is assigned, but the food has not been marked picked up.'
};
export async function answerOrderQuestion(actor:Principal,id:string,question:string){
  // The model is permitted to select a read-only tool, not to author status or ETA.
  let intent=/late|delay|why/i.test(question)?'delay':'location';
  let toolMode='local';
  if(env.GEMINI_API_KEY&&env.GEMINI_MODEL){
    try{
      const response=await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(env.GEMINI_MODEL)+':generateContent',{
        method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':env.GEMINI_API_KEY},
        body:JSON.stringify({contents:[{parts:[{text:'Choose the order context tool and the intent location or delay. Question: '+question}]}],
          tools:[{functionDeclarations:[{name:'get_order_context',description:'Read current order status and delay reason',parameters:{type:'OBJECT',properties:{intent:{type:'STRING',enum:['location','delay']}},required:['intent']}}]}],
          toolConfig:{functionCallingConfig:{mode:'ANY',allowedFunctionNames:['get_order_context']}}}),
        signal:AbortSignal.timeout(5000)
      });
      if(response.ok){
        const output=await response.json() as {candidates?:{content?:{parts?:{functionCall?:{name:string;args?:{intent:string}}}[]}}[]};
        const call=output.candidates?.[0]?.content?.parts?.find(p=>p.functionCall)?.functionCall;
        if(call?.name==='get_order_context'&&['location','delay'].includes(call.args?.intent??'')){
          intent=call.args!.intent;toolMode='gemini';
        }
      }
    }catch(err){console.warn('AI tool selection unavailable; using local intent routing',err instanceof Error?err.message:'unknown error')}
  }
  const data=await orderContext(id,actor);
  const delay_reason=classifyDelay(data);
  let answer='Your order status is '+data.status+'. '+reasons[delay_reason];
  if(data.eta_minutes!==null)answer+=' Estimated time remaining: '+data.eta_minutes+' minutes.';
  else if(data.status!=='CANCELLED'&&data.status!=='DELIVERED')answer+=' A reliable ETA is not currently available.';
  if(intent==='delay'&&['IN_TRANSIT','PREPARING','RIDER_EN_ROUTE_TO_RESTAURANT'].includes(delay_reason))
    answer+=' The available data does not confirm a specific delay.';
  return {answer,delay_reason,order:data,tool_calls:[{name:'get_order_context',order_id:id}],tool_mode:toolMode};
}
