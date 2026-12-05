<template>
  <ElDrawer v-bind="$attrs" :model-value="modelValue" :title="title" :append-to-body="true"
    :direction="mobile ? 'btt' : direction" :size="mobile ? height+'%' : size"
    :class="{ 'snap-sheet': mobile }" @update:model-value="$emit('update:modelValue',$event)">
    <template v-if="mobile" #header="{ titleId, titleClass }">
      <div class="sheet-heading">
        <div class="sheet-grip" role="slider" tabindex="0" aria-label="抽屉高度" aria-orientation="vertical"
          :aria-valuenow="Math.round(height)" aria-valuemin="38" aria-valuemax="94" :aria-valuetext="Math.round(height)+'%'"
          @pointerdown="start" @pointermove="move" @pointerup="end" @pointercancel="resetDrag" @lostpointercapture="resetDrag"
          @keydown.up.prevent="step(1)" @keydown.down.prevent="step(-1)" @keydown.home.prevent="snap(0)" @keydown.end.prevent="snap(2)"><i/></div>
        <span :id="titleId" :class="titleClass" role="heading" aria-level="2">{{ title }}</span>
      </div>
    </template>
    <slot/>
    <template v-if="$slots.footer" #footer><slot name="footer"/></template>
  </ElDrawer>
</template>
<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElDrawer } from 'element-plus'
defineOptions({name:'ElDrawer',inheritAttrs:false})
const props=defineProps({modelValue:Boolean,title:String,size:String,direction:{type:String,default:'rtl'}})
defineEmits(['update:modelValue'])
const stops=[38,66,94], height=ref(stops[1]), mobile=ref(false)
const narrow=matchMedia('(max-width:760px)'), reduce=matchMedia('(prefers-reduced-motion:reduce)')
let target=1, drag=null, frame=0
const clamp=h=>Math.min(94,Math.max(38,h))
function halt(){cancelAnimationFrame(frame);frame=0}
function snap(index,velocity=0){
  halt();target=Math.min(2,Math.max(0,index))
  const goal=stops[target]
  if(reduce.matches){height.value=goal;return}
  let prev=performance.now()
  function tick(now){
    const dt=Math.min(.024,(now-prev)/1000);prev=now
    velocity+=((goal-height.value)*330-velocity*34)*dt
    height.value=clamp(height.value+velocity*dt)
    if(Math.abs(height.value-goal)<.08 && Math.abs(velocity)<1){height.value=goal;frame=0}
    else frame=requestAnimationFrame(tick)
  }
  frame=requestAnimationFrame(tick)
}
function step(delta){snap(target+delta)}
function start(e){
  if(drag || !e.isPrimary || e.button!==0)return
  halt()
  const box=e.currentTarget.closest('.el-overlay').getBoundingClientRect()
  drag={id:e.pointerId,start:e.clientY,h:height.value,unit:100/box.height,y:e.clientY,time:e.timeStamp,v:0}
  e.currentTarget.setPointerCapture(e.pointerId)
}
function move(e){
  if(drag?.id!==e.pointerId)return
  const dt=e.timeStamp-drag.time
  if(dt>0)drag.v=Math.max(-160,Math.min(160,(drag.y-e.clientY)*drag.unit*1000/dt))
  drag.time=e.timeStamp;drag.y=e.clientY
  height.value=clamp(drag.h+(drag.start-e.clientY)*drag.unit)
}
function end(e){
  if(drag?.id!==e.pointerId)return
  const v=e.timeStamp-drag.time<100?drag.v:0
  const projected=height.value+v*.12
  drag=null
  snap(stops.reduce((best,h,i)=>Math.abs(projected-h)<Math.abs(projected-stops[best])?i:best,0),v)
}
function resetDrag(e){if(drag?.id===e.pointerId){drag=null;snap(target)}}
function reset(){halt();drag=null;target=1;height.value=stops[1];mobile.value=narrow.matches}
function preference(){if(reduce.matches && frame){halt();height.value=stops[target]}}
watch(()=>props.modelValue,reset,{flush:'sync'})
onMounted(()=>{reset();narrow.addEventListener('change',reset);reduce.addEventListener('change',preference)})
onBeforeUnmount(()=>{halt();narrow.removeEventListener('change',reset);reduce.removeEventListener('change',preference)})
</script>
<style>
.el-drawer.snap-sheet { border-radius: 16px 16px 0 0; }
.snap-sheet .el-drawer__header { margin:0; padding:0 16px 10px; align-items:flex-end; }
.sheet-heading { flex:1; min-width:0; }
.sheet-grip { height:44px; display:grid; place-items:center; touch-action:none; user-select:none; cursor:ns-resize; }
.sheet-grip i { width:40px; height:5px; border-radius:5px; background:#8491a3; }
.snap-sheet .el-drawer__body { min-height:0; overscroll-behavior:contain; padding-bottom:max(16px,env(safe-area-inset-bottom)); }
</style>
