import {generateKeyPairSync,randomBytes,sign} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {AuthorityStore} from '../../server/store.mjs'

export function fixture(){
  const base=process.platform==='win32'?path.resolve('D:/CodexData/temp'):os.tmpdir();mkdirSync(base,{recursive:true})
  const directory=mkdtempSync(path.join(base,'payment-checkout-test-'))
  const {privateKey:signingKey}=generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'}})
  const merchant=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}})
  const wechat=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}})
  const store=new AuthorityStore({database:':memory:',privateKey:signingKey,ownerUsername:'owner',ownerPassword:'Payment-checkout-test-2026'});store.dataDirectory=directory
  store.createCustomer({id:'742',name:'见高山电竞'},'owner')
  const project=store.management.saveProject(null,{customerId:'742',productId:'detla',name:'见高山电竞 742',maintenanceUntil:'2027-12-01T15:59:59.000Z'},'owner').id
  const instance='4aa1ade5-cd37-4d25-bd31-5f4f0fba391d'
  store.createInstance({id:instance,customerId:'742',projectId:project,name:'见高山电竞 742',domains:['jgsapi.kk520yy.com','jgs.kk520yy.com'],clientVersion:'1.5.10'},'owner')
  store.updateModule('advanced_income_reports',{priceCents:9900,termDays:365,status:'ACTIVE'},'owner')
  const merchantKey=store.management.uploadPaymentKey({kind:'private',filename:'apiclient_key.pem',contentBase64:Buffer.from(merchant.privateKey).toString('base64')},'owner')
  const wechatKey=store.management.uploadPaymentKey({kind:'public',filename:'pub_key.pem',contentBase64:Buffer.from(wechat.publicKey).toString('base64')},'owner')
  store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['OFFICIAL'],config:{appId:'',officialAppId:'wx-official-test',officialAppSecret:'official-secret',officialReturnOrigin:'https://auth.example.com',merchantId:'1900000109',apiV3Key:'12345678901234567890123456789012',merchantSerialNo:'SERIAL',privateKeyPath:merchantKey.path,publicKeyId:'PUB_KEY_TEST',publicKeyPath:wechatKey.path,notifyUrl:'https://auth.example.com/api/pay/wx/notify'}},'owner')
  store.management.saveProject(project,{name:'见高山电竞 742',maintenanceUntil:'2027-12-01T15:59:59.000Z',paymentProvider:'wechat_pay',paymentMethods:['OFFICIAL']},'owner')
  return {store,project,instance,wechat,merchant,cleanup(){store.close();if(path.dirname(path.resolve(directory))===path.resolve(base))rmSync(directory,{recursive:true,force:true})}}
}

export function signedWechatBody(body,privateKey,serial='PUB_KEY_TEST'){
  const timestamp=Math.floor(Date.now()/1000).toString(),nonce=randomBytes(16).toString('hex')
  const signature=sign('RSA-SHA256',Buffer.from(`${timestamp}\n${nonce}\n${body}\n`),privateKey).toString('base64')
  return {'wechatpay-signature':signature,'wechatpay-timestamp':timestamp,'wechatpay-nonce':nonce,'wechatpay-serial':serial,'content-type':'application/json'}
}
