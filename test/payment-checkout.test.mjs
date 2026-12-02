import test from 'node:test'
import assert from 'node:assert/strict'
import {createCipheriv,createPublicKey,verify} from 'node:crypto'
import {fixture,signedWechatBody} from './helpers/payment-fixture.mjs'
import {PaymentService} from '../server/payments.mjs'

test('hosted checkout creates a central order and paid notification issues the license',async()=>{
  const f=fixture();try{
    const apiV3Key='12345678901234567890123456789012'
    const requests=[]
    const fetcher=async(url,options={})=>{
      requests.push({url:String(url),options})
      if(String(url).includes('/v3/pay/transactions/jsapi')){
        const body=JSON.stringify({prepay_id:'wx-prepay-test'})
        return new Response(body,{status:200,headers:signedWechatBody(body,f.wechat.privateKey,'PLATFORM_TEST')})
      }
      if(String(url).includes('open.weixin.qq.com'))return new Response(JSON.stringify({errcode:0,openid:'openid-test'}),{status:200})
      throw new Error('unexpected fetch '+url)
    }
    const payments=new PaymentService(f.store,{fetcher});payments.platformCertificates.set('PLATFORM_TEST',createPublicKey(f.wechat.publicKey));payments.certificateExpiresAt=Date.now()+11*60*60*1000
    const license=f.store.management.identity(f.instance,'owner')
    const created=await payments.createCheckout({license,version:'1.5.9',moduleId:'advanced_income_reports'},'https://auth.example.com')
    assert.equal(created.checkout.format,'cangshuo-checkout-v1')
    assert(verify(null,Buffer.from(created.checkout.format+'.'+created.checkout.payload),f.store.publicKey,Buffer.from(created.checkout.signature,'base64url')))
    const claims=JSON.parse(Buffer.from(created.checkout.payload,'base64url'))
    assert.equal(claims.amountCents,9900);assert.match(claims.checkoutUrl,/^https:\/\/auth\.example\.com\/pay\/[A-Za-z0-9_-]{43}$/)
    const token=claims.checkoutUrl.split('/').pop(),summary=payments.summary(token)
    assert.equal(summary.moduleName,'收益对比分析');assert.equal(summary.amountCents,9900);assert.equal(summary.status,'UNPAID');assert.deepEqual(summary.methods,['OFFICIAL'])

    const oauth=new URL(payments.oauthUrl(token,'https://wrong-proxy.example.com'))
    assert.equal(oauth.searchParams.get('appid'),'wx-official-test')
    assert.equal(oauth.searchParams.get('redirect_uri'),`https://auth.example.com/api/pay/wx/oauth-callback?token=${token}`)

    const payParams=await payments.prepayOfficial(token,'openid-test')
    assert.equal(payParams.appId,'wx-official-test');assert.equal(payParams.package,'prepay_id=wx-prepay-test')
    const payment=f.store.db.prepare('SELECT * FROM online_payments WHERE order_id=?').get(claims.orderId)
    assert.equal(payment.method,'OFFICIAL');assert.equal(payment.openid,'openid-test')
    f.store.db.prepare("UPDATE payment_providers SET enabled=0 WHERE id='wechat_pay'").run()

    const transaction={mchid:'1900000109',appid:'wx-official-test',out_trade_no:payment.out_trade_no,transaction_id:'420000TEST',payer:{openid:'openid-test'},trade_type:'JSAPI',trade_state:'SUCCESS',amount:{total:9900,currency:'CNY'}}
    const nonce='abcdefghijkl',associated='transaction';const cipher=createCipheriv('aes-256-gcm',Buffer.from(apiV3Key),Buffer.from(nonce));cipher.setAAD(Buffer.from(associated));const encrypted=Buffer.concat([cipher.update(JSON.stringify(transaction)),cipher.final(),cipher.getAuthTag()])
    const notification=JSON.stringify({id:'evt-test',event_type:'TRANSACTION.SUCCESS',resource:{algorithm:'AEAD_AES_256_GCM',ciphertext:encrypted.toString('base64'),nonce,associated_data:associated}})
    const result=await payments.notification(signedWechatBody(notification,f.wechat.privateKey,'PLATFORM_TEST'),notification)
    assert.equal(result.paid,true)
    assert.equal(f.store.db.prepare('SELECT status FROM orders WHERE id=?').get(claims.orderId).status,'PAID')
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM licenses WHERE order_id=?').get(claims.orderId).count,1)
    const replay=await payments.notification(signedWechatBody(notification,f.wechat.privateKey,'PLATFORM_TEST'),notification)
    assert.equal(replay.paid,true);assert.equal(replay.idempotent,true)
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM licenses WHERE order_id=?').get(claims.orderId).count,1)
    assert.equal(requests.length,1)
  }finally{f.cleanup()}
})

test('client checkout refuses an unsigned or foreign license without creating an order',async()=>{
  const f=fixture();try{
    const payments=new PaymentService(f.store,{fetcher:async()=>{throw new Error('must not call')}})
    await assert.rejects(()=>payments.createCheckout({license:{format:'delta-license-v1',payload:'bad',signature:'bad'},version:'1.5.9',moduleId:'advanced_income_reports'},'https://auth.example.com'),/授权|签名/)
    assert.equal(f.store.lists().orders.length,0)
  }finally{f.cleanup()}
})

test('stale unpaid quotes are cancelled and checkout always uses the current price',async()=>{
  const f=fixture();try{
    const payments=new PaymentService(f.store)
    const license=f.store.management.identity(f.instance,'owner')

    // Simulate an order created by the previous release before its price changed.
    const old=f.store.createOrder({instanceId:f.instance,moduleId:'advanced_income_reports'},'client')
    f.store.db.prepare("UPDATE modules SET price_cents=19900 WHERE id='advanced_income_reports'").run()
    const repriced=await payments.createCheckout({license,version:'1.6.1',moduleId:'advanced_income_reports'},'https://auth.example.com')
    const repricedClaims=JSON.parse(Buffer.from(repriced.checkout.payload,'base64url'))
    assert.equal(repricedClaims.amountCents,19900)
    assert.notEqual(repricedClaims.orderId,old.id)
    assert.equal(f.store.db.prepare('SELECT status FROM orders WHERE id=?').get(old.id).status,'CANCELLED')

    // A later operator price change invalidates the current unpaid checkout immediately.
    f.store.updateModule('advanced_income_reports',{priceCents:24900,termDays:365,status:'ACTIVE'},'owner')
    const token=repricedClaims.checkoutUrl.split('/').pop()
    assert.equal(payments.summary(token).status,'CANCELLED')
    const current=await payments.createCheckout({license,version:'1.6.1',moduleId:'advanced_income_reports'},'https://auth.example.com')
    const currentClaims=JSON.parse(Buffer.from(current.checkout.payload,'base64url'))
    assert.equal(currentClaims.amountCents,24900)
    assert.notEqual(currentClaims.orderId,repricedClaims.orderId)

    // A paid order remains an immutable quote snapshot and is never cancelled by later repricing.
    f.store.markPaid(currentClaims.orderId,{reference:'paid-quote-test'},'owner')
    f.store.updateModule('advanced_income_reports',{priceCents:29900,termDays:365,status:'ACTIVE'},'owner')
    assert.equal(f.store.db.prepare('SELECT status FROM orders WHERE id=?').get(currentClaims.orderId).status,'PAID')
  }finally{f.cleanup()}
})
