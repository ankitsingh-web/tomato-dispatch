import { Router } from 'express';
import { authenticate, principal } from '../auth/auth.ts';
import { uuid } from '../../shared/validation.ts';
import { orderContext } from './context.ts';
import { trackingEvents, type TrackingEvent } from './events.ts';

export const trackingRouter=Router();
trackingRouter.get('/:id/track',authenticate,async(req,res)=>{
  const id=uuid.parse(req.params.id), actor=principal(req);
  let snapshot=await orderContext(id,actor);
  res.status(200).set({
    'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform',
    'Connection':'keep-alive','X-Accel-Buffering':'no'
  });
  res.flushHeaders();
  let closed=false,busy=false,dirty=false,last='';
  const send=()=>{
    const data=JSON.stringify(snapshot);
    if(data!==last){res.write('event: tracking\ndata: '+data+'\n\n');last=data}
  };
  const refresh=async()=>{
    if(closed)return;
    if(busy){dirty=true;return}
    busy=true;
    try{
      do{dirty=false;snapshot=await orderContext(id,actor);if(!closed)send()}while(dirty&&!closed);
    }catch(err){console.error('Tracking stream failed',err);res.end()}
    finally{busy=false}
  };
  const onEvent=(event:TrackingEvent)=>{
    if(event.order_id===id||(snapshot.rider_id&&event.rider_id===snapshot.rider_id))void refresh();
  };
  trackingEvents.on('update',onEvent);
  const heartbeat=setInterval(()=>{if(!closed){res.write(': heartbeat\n\n');void refresh()}},5000);
  res.on('close',()=>{closed=true;clearInterval(heartbeat);trackingEvents.off('update',onEvent)});
  send();
  // Cover a state change between the initial read and event subscription.
  void refresh();
});
