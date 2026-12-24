const ref=(name:string)=>({$ref:'#/components/schemas/'+name});
const body=(schema:unknown)=>({required:true,content:{'application/json':{schema}}});
const json=(schema:unknown,description='Success')=>({description,content:{'application/json':{schema}}});
const errors={
  '400':json(ref('Error'),'Invalid input'),
  '401':json(ref('Error'),'Unauthorized'),
  '403':json(ref('Error'),'Forbidden'),
  '404':json(ref('Error'),'Not found'),
  '409':json(ref('Error'),'Conflict')
};
const idParam=(name='id')=>({name,in:'path',required:true,schema:{type:'string',format:'uuid'}});
const bearer=[{bearerAuth:[]}];
const point={type:'object',required:['lat','lng'],properties:{lat:{type:'number',minimum:-85.05112878,maximum:85.05112878},lng:{type:'number',minimum:-180,maximum:180}}};
const id={type:'string',format:'uuid'};
const actor={type:'object',required:['id','token'],properties:{id,token:{type:'string'}}};
const status={type:'string',enum:['PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED']};
const auth={security:bearer};

export const openapi={
  openapi:'3.0.3',info:{title:'Tomato Dispatch API',version:'0.1.0',description:'Order lifecycle, payments, asynchronous rider dispatch and live tracking.'},
  servers:[{url:'/'}],
  components:{
    securitySchemes:{bearerAuth:{type:'http',scheme:'bearer',bearerFormat:'JWT'}},
    schemas:{
      Coordinates:point,
      Error:{type:'object',required:['error'],properties:{error:{type:'object',required:['code','message'],properties:{code:{type:'string'},message:{type:'string'},details:{type:'array',items:{type:'object'}}}}}},
      Actor:actor,
      Order:{type:'object',required:['id','status','total'],properties:{
        id,customer_id:id,restaurant_id:id,rider_id:{...id,nullable:true},status,total:{type:'number'},
        payment_status:{type:'string',enum:['PENDING','PAID']},pickup_lat:{type:'number'},pickup_lng:{type:'number'},
        delivery_lat:{type:'number'},delivery_lng:{type:'number'},items:{type:'array',items:{type:'object'}},created_at:{type:'string',format:'date-time'},updated_at:{type:'string',format:'date-time'}
      }},
      Tracking:{type:'object',properties:{order_id:id,status,rider_id:{...id,nullable:true},rider_location:{...point,nullable:true},eta_seconds:{type:'integer',nullable:true},eta_minutes:{type:'integer',nullable:true}}},
      Offer:{type:'object',required:['offer_id','order_id'],properties:{offer_id:id,order_id:id}}
    }
  },
  paths:{
    '/health':{get:{summary:'API liveness',responses:{'200':json({type:'object',properties:{status:{type:'string'}}})}}},
    '/api/auth/register':{post:{summary:'Register customer, restaurant or rider',requestBody:body({type:'object',required:['email','password'],properties:{email:{type:'string',format:'email'},password:{type:'string',minLength:12},role:{type:'string',enum:['customer','restaurant','rider']},location:ref('Coordinates'),capacity:{type:'integer',minimum:1,maximum:10}}}),responses:{'201':json(ref('Actor')),...errors}}},
    '/api/auth/login':{post:{summary:'Issue JWT',requestBody:body({type:'object',required:['email','password'],properties:{email:{type:'string'},password:{type:'string'}}}),responses:{'200':json(ref('Actor')),...errors}}},
    '/api/eval/actors':{post:{summary:'Provision evaluator actors (flag required)',requestBody:body({type:'object',required:['riders','restaurants','customers','near','rider_capacity'],properties:{riders:{type:'integer',minimum:0},restaurants:{type:'integer',minimum:0},customers:{type:'integer',minimum:0},near:ref('Coordinates'),rider_capacity:{type:'integer',minimum:1}}}),responses:{'200':json({type:'object',properties:{riders:{type:'array',items:{allOf:[ref('Actor'),{type:'object',properties:{capacity:{type:'integer'}}}]}},restaurants:{type:'array',items:ref('Actor')},customers:{type:'array',items:ref('Actor')}}}),...errors}}},
    '/api/orders':{post:{summary:'Create customer order (idempotent)',...auth,parameters:[{name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',maxLength:200}}],requestBody:body({type:'object',required:['restaurant_id','total'],properties:{restaurant_id:id,total:{type:'number',minimum:0.01},delivery_location:ref('Coordinates'),items:{type:'array',items:{type:'object',properties:{name:{type:'string'},price:{type:'number'},quantity:{type:'integer'}}}}}}),responses:{'201':json(ref('Order'),'Created'),'200':json(ref('Order'),'Existing order'),...errors}}},
    '/api/orders/{id}':{get:{summary:'Get an authorized order',...auth,parameters:[idParam()],responses:{'200':json(ref('Order')),...errors}}},
    '/api/orders/{id}/status':{post:{summary:'Transition order status',...auth,parameters:[idParam()],requestBody:body({type:'object',required:['status'],properties:{status}}),responses:{'200':json(ref('Order')),...errors}}},
    '/api/orders/{id}/track':{get:{summary:'Stream tracking events using SSE',description:'Use Authorization: Bearer with a streaming HTTP client. Each tracking event carries a JSON Tracking snapshot.',...auth,parameters:[idParam()],responses:{'200':{description:'SSE stream',content:{'text/event-stream':{schema:{type:'string'}}}},...errors}}},
    '/api/riders/{id}/location':{post:{summary:'Send rider location heartbeat',...auth,parameters:[idParam()],requestBody:body(ref('Coordinates')),responses:{'200':json(ref('Coordinates')),...errors}}},
    '/api/riders/{id}/offers':{get:{summary:'List pending unexpired rider offers',...auth,parameters:[idParam()],responses:{'200':json({type:'object',properties:{offers:{type:'array',items:ref('Offer')}}}),...errors}}},
    '/api/riders/{id}/offers/{offerId}/accept':{post:{summary:'Accept an offer atomically',...auth,parameters:[idParam(),idParam('offerId')],responses:{'200':json(ref('Order')),...errors}}},
    '/api/payments/webhook':{post:{summary:'Process signed payment success',parameters:[{name:'X-Signature',in:'header',required:true,schema:{type:'string'},description:'t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>'}],requestBody:body({type:'object',required:['id','type','data'],properties:{id:{type:'string'},type:{type:'string',enum:['payment.succeeded']},data:{type:'object',required:['order_id','amount'],properties:{order_id:id,amount:{type:'number'}}}}}),responses:{'200':json({type:'object',properties:{received:{type:'boolean'}}}),...errors}}},
    '/api/support/ask':{post:{summary:'Ask about a real order or delay',...auth,requestBody:body({type:'object',required:['order_id','question'],properties:{order_id:id,question:{type:'string',maxLength:1000}}}),responses:{'200':json({type:'object',properties:{answer:{type:'string'},delay_reason:{type:'string'},order:ref('Tracking'),tool_mode:{type:'string'}}}),...errors}}}
  }
};
