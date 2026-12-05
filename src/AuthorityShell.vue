<template>
  <div class="shell" :class="{ 'is-collapsed': sidebarCollapsed }">
    <Transition name="nav-fade">
      <button v-if="menuOpen" type="button" class="nav-backdrop" aria-label="关闭菜单" tabindex="-1" @click="$emit('dismiss')"/>
    </Transition>
    <aside id="operator-sidebar" :class="{ 'is-open': menuOpen }" :inert="mobileNav && !menuOpen">
      <div class="brand">
        <div class="brand-mark"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 16 9 5 9-5"/></svg></div>
        <div class="brand-copy"><strong>沧烁授权中心</strong></div>
      </div>
      <nav ref="nav" class="nav-scroll" :class="{'has-selection-marker':marker}" aria-label="运营菜单">
        <span v-if="marker" class="nav-selection-marker" :style="marker" aria-hidden="true"/>
        <section v-for="group in navigationGroups" :key="group.id" class="nav-section" :aria-labelledby="'nav-group-'+group.id">
          <h2 :id="'nav-group-'+group.id" class="nav-label">{{ group.name }}</h2>
          <button v-for="item in group.items" :key="item.id" type="button"
            :class="{ selected: page === item.id }" :aria-current="page === item.id ? 'page' : undefined"
            :aria-label="item.name" :title="item.name" @click="$emit('navigate',item.id)">
            <component :is="item.icon" aria-hidden="true"/><span>{{ item.name }}</span>
          </button>
        </section>
      </nav>
      <div class="aside-controls">
        <button type="button" class="sidebar-collapse" :aria-label="sidebarCollapsed ? '展开侧栏' : '收起侧栏'" :aria-expanded="!sidebarCollapsed" @click="$emit('toggle-collapse')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 17-5-5 5-5"/><path d="m18 17-5-5 5-5"/></svg><span>{{ sidebarCollapsed ? '展开菜单' : '收起菜单' }}</span>
        </button>
      </div>
    </aside>
    <div class="workspace" :inert="mobileNav && menuOpen">
      <slot name="header"/>
      <slot/>
    </div>
    <slot name="overlays"/>
  </div>
</template>
<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { navigationGroups } from './navigation.js'
const props=defineProps({ page:String, menuOpen:Boolean, mobileNav:Boolean, sidebarCollapsed:Boolean })
defineEmits(['navigate','dismiss','toggle-collapse'])
const nav=ref(null), marker=ref(null)
function pinSelection(){
  const container=nav.value
  const row=container?.querySelector('button[aria-current="page"]')
  if(!row?.offsetHeight)return
  marker.value={'--nav-selection-y':row.offsetTop+'px','--nav-selection-h':row.offsetHeight+'px','--nav-selection-x':row.offsetLeft+'px','--nav-selection-w':row.offsetWidth+'px'}
}
let observer
onMounted(()=>{
  pinSelection()
  observer=new ResizeObserver(pinSelection)
  if(nav.value)observer.observe(nav.value)
})
watch(()=>[props.page,props.menuOpen,props.mobileNav,props.sidebarCollapsed],pinSelection,{flush:'post'})
onBeforeUnmount(()=>observer?.disconnect())
</script>
