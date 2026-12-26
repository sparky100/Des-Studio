// App.jsx — Thin shell: auth listener + routing only
// All simulation logic is in engine/
// All UI components are in ui/
// All DB operations are in db/

import { useState, useEffect, useCallback, useRef } from "react";
import { touchLastActive }                  from "./db/supabase.js";
import { applySessionTokens, getSession, onAuthStateChange, signOut as authSignOut } from "./db/auth.js";
import { fetchModels, fetchProfiles,
         saveModel, deleteModel,
         setVisibility, setAccess, forkModel,
         fetchRunStatsForModels,
         validateDbSchema,
         fetchUserSettings,
         getPlatformConfig,
         updateModelTags,
         getNextVersion, createVersion } from "./db/models.js";
import { saveLocalModel } from "./db/local.js";
import { GOOGLE_FONT_URL } from "./ui/shared/tokens.js";
import { ErrorBoundary, Btn }              from "./ui/shared/components.jsx";
import { ModalShell }                      from "./ui/shared/ModalShell.jsx";
import { useConfirm }                      from "./ui/shared/useConfirm.jsx";
import { useTheme }                         from "./ui/shared/ThemeContext.jsx";
import { HelpAssistant }                    from "./ui/HelpAssistant.jsx";
import { AuthShell }                        from "./ui/AuthShell.jsx";
import { AppNavBar }                        from "./ui/AppNavBar.jsx";
import { ModelLibrary }                     from "./ui/ModelLibrary.jsx";
import { extractImportedModelPayload, buildModelUpdateFromImport, canEditModel } from "./ui/shared/utils.js";
import { ModelDetail }                      from "./ui/ModelDetailWithSavedPatterns.jsx";
import { inlineSchedulesForExport, modelPayloadFromTemplate } from "./ui/modelDetailHelpers.js";
import { StakeholderView }                  from "./ui/StakeholderView.jsx";
import { validateModel }                    from "./engine/validation.js";
import { parseImportLink, validateLinkModel } from "./utils/importLink.js";
import { ImportPreview }                    from "./ui/ImportPreview.jsx";
import DashboardView                        from "./ui/share/DashboardView.jsx";
import { PublicModelPage }                 from "./ui/public/PublicModelPage.jsx";
import { PublicGallery }                   from "./ui/public/PublicGallery.jsx";
import { fetchPublishedModel, buildPublishedSchedulesMap } from "./db/published.js";
import { AdminPanel }                       from "./ui/AdminPanel.jsx";
import { UserSettingsPanel }               from "./ui/UserSettingsPanel.jsx";


function createSampleMm1Model() {
  return {
    name: "Sample M/M/1 Queue",
    description: "Single-server queue with exponential arrivals and service.",
    visibility: "private",
    access: {},
    entityTypes: [
      { id: "et_cust", name: "Customer", role: "customer", count: 0, attrDefs: [] },
      { id: "et_srv", name: "Server", role: "server", count: 1, attrDefs: [] },
    ],
    stateVariables: [],
    bEvents: [
      {
        id: "b_arrive",
        name: "Arrival",
        scheduledTime: "0",
        // Route explicitly into the declared "Customer" queue. Bare
        // ARRIVE(Customer) defaults to a queue named "CustomerQueue", which
        // this model does not declare — entities then wait in a queue the
        // Seize condition (queue(Customer).length) never sees, and nobody is
        // ever served. The visual designer always emits the explicit
        // two-argument form for the same reason.
        effect: ["ARRIVE(Customer, Customer)"],
        schedules: [
          {
            eventId: "b_arrive",
            dist: "Exponential",
            distParams: { mean: String(1 / 0.9) },
          },
        ],
      },
      {
        id: "b_complete",
        name: "Complete",
        scheduledTime: "9999",
        effect: ["COMPLETE()"],
        schedules: [],
      },
    ],
    cEvents: [
      {
        id: "c_seize",
        name: "Seize",
        condition: "queue(Customer).length > 0 AND idle(Server).count > 0",
        effect: ["ASSIGN(Customer, Server)"],
        cSchedules: [
          {
            eventId: "b_complete",
            dist: "Exponential",
            distParams: { mean: "1" },
            useEntityCtx: true,
          },
        ],
      },
    ],
    queues: [
      {
        id: "q_customer",
        name: "Customer",
        customerType: "Customer",
        capacity: "",
        discipline: "FIFO",
        description: "Default customer waiting line.",
      },
    ],
  };
}

export { createSampleMm1Model, extractImportedModelPayload };

// ── App ───────────────────────────────────────────────────────────────────────
export default function App({ onThemeChange }){
  const { C, FONT } = useTheme();
  const { confirm, confirmDialog } = useConfirm();
  const lastActiveTouched=useRef(false)
  const [session,setSession]=useState(null)
  const [profile,setProfile]=useState(null)
  const [profiles,setProfiles]=useState([])
  const [models,setModels]=useState([])
  const [libraryTab,setLibraryTab]=useState('my')
  const [openId,setOpenId]=useState(null)
  const [showAdmin,setShowAdmin]=useState(false)
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [showForkConfirm,setShowForkConfirm]=useState(false)
  const [modelToFork,setModelToFork]=useState(null)
  const [modelToCopy,setModelToCopy]=useState(null)
  const [showCopyConfirm,setShowCopyConfirm]=useState(false)
  const [openModelOptions,setOpenModelOptions]=useState({ initialTab: undefined, autoRun: false, showStarterGuide: true })
  const [importStatus,setImportStatus]=useState(null)
  const [runStatsError,setRunStatsError]=useState('')
  const [actionError,setActionError]=useState('')
  const [localModel,setLocalModel]=useState(null)
  const [isRecoverySession,setIsRecoverySession]=useState(false)
  const [showSettings,setShowSettings]=useState(false)
  const [shareToken,setShareToken]=useState(null)
  const [publicRoute,setPublicRoute]=useState(null)
  const [pendingImport,setPendingImport]=useState(null)
  const [pendingModelId,setPendingModelId]=useState(null)
  const [pendingModelView,setPendingModelView]=useState(false)
  const [publishedViewer,setPublishedViewer]=useState(null)
  const [helpOpen,setHelpOpen]=useState(false)
  const [tierPolicies,setTierPolicies]=useState(null)
  const [signedInThisSession,setSignedInThisSession]=useState(false)
  const welcomeShownRef = useRef(false)

  // Dev-only: probe des_models schema on mount to catch drift early.
  useEffect(()=>{
    if(process.env.NODE_ENV==='development'){validateDbSchema()}
  },[])

  useEffect(()=>{
    const hash=window.location.hash
    if(hash.startsWith('#import')){
      parseImportLink(hash).then(({model,targetId})=>{
        const {errors,warnings}=validateLinkModel(model)
        setPendingImport({model,targetId,errors,warnings})
      }).catch(()=>{/* malformed or stale import link — ignore */})
    }
    const modelLinkMatch=hash.match(/^#model\/([^/?]+)/)
    if(modelLinkMatch){
      const wantsView=/[?&]view=1(?:&|$)/.test(hash)
      setPendingModelId(modelLinkMatch[1])
      setPendingModelView(wantsView)
      sessionStorage.setItem('des.pendingModelId',modelLinkMatch[1])
      if(wantsView)sessionStorage.setItem('des.pendingModelView','1');else sessionStorage.removeItem('des.pendingModelView')
    }
  },[])

  // Session handoff from Compass: `?access_token=...&refresh_token=...` may arrive ahead of
  // the `#model/{id}` hash (e.g. `/?access_token=...&refresh_token=...#model/abc`). This is
  // checked against location.search independently of the hash parsing above, which is
  // unaffected either way.
  useEffect(()=>{
    const params=new URLSearchParams(window.location.search)
    const access_token=params.get('access_token')
    const refresh_token=params.get('refresh_token')
    if(!access_token || !refresh_token)return
    applySessionTokens(access_token,refresh_token).then(()=>{
      params.delete('access_token')
      params.delete('refresh_token')
      const newSearch=params.toString()
      const newUrl=window.location.pathname+(newSearch?`?${newSearch}`:'')+window.location.hash
      window.history.replaceState(null,'',newUrl)
    }).catch(error=>{
      console.warn('[session-handoff] applySessionTokens failed:',error.message)
    })
  },[])

  useEffect(()=>{
    getSession().then((session)=>{
      setSession(session)
      if(!session)setLoading(false)
    })
    const subscription=onAuthStateChange((event,session)=>{
      if(event==='PASSWORD_RECOVERY'){setIsRecoverySession(true)}
      if(session && (event==='SIGNED_IN'||event==='SIGNED_UP')){setLoading(true);setSignedInThisSession(true);welcomeShownRef.current=false}
      setSession(session)
      if(!session){setLoading(false);setModels([]);setProfile(null);setIsRecoverySession(false);setSignedInThisSession(false);setPublishedViewer(null)}
      if(session && (event==='SIGNED_IN'||event==='SIGNED_UP')){
        const stored=sessionStorage.getItem('des.pendingImport')
        if(stored){
          try{
            const model=JSON.parse(stored)
            const targetId=sessionStorage.getItem('des.pendingImportTarget')||null
            const {errors,warnings}=validateLinkModel(model)
            setPendingImport({model,targetId,errors,warnings})
            sessionStorage.removeItem('des.pendingImport')
            sessionStorage.removeItem('des.pendingImportTarget')
          }catch(_){/* malformed or stale import link — ignore */}
        }
        const storedModelId=sessionStorage.getItem('des.pendingModelId')
        if(storedModelId){
          setPendingModelId(storedModelId)
          setPendingModelView(sessionStorage.getItem('des.pendingModelView')==='1')
          sessionStorage.removeItem('des.pendingModelId')
          sessionStorage.removeItem('des.pendingModelView')
        }
      }
    })
    return ()=>subscription.unsubscribe()
  },[])

  useEffect(()=>{
    const check=()=>{
      const m=window.location.hash.match(/^#share\/(.+)$/)
      setShareToken(m?m[1]:null)
      // Public routes (ADR-025): a published model and the public gallery are
      // reachable WITHOUT an account. They are dispatched before the session
      // check below, so a signed-out visitor sees them rather than a sign-in
      // form. `#/published/<id>` is a published model's public page;
      // `#/published` is the gallery. `#model/<id>` is deliberately a
      // DIFFERENT route — it opens the model in the app and needs an account.
      // A published model route may carry a result link's settings query
      // (ADR-027): `#/published/<id>?p=…&v=…` — parsed by the public page.
      const p=window.location.hash.match(/^#\/published(?:\/([^/?]+))?(?:\?[^#]*)?\/?$/)
      setPublicRoute(p?{kind:p[1]?'model':'gallery',modelId:p[1]||null}:null)
      // A `#model/<id>` deep link pasted into an already-open tab should
      // open the model, not do nothing.
      const mlink=window.location.hash.match(/^#model\/([^/?]+)/)
      if(mlink){
        const wantsView=/[?&]view=1(?:&|$)/.test(window.location.hash)
        setPendingModelId(mlink[1])
        setPendingModelView(wantsView)
        sessionStorage.setItem('des.pendingModelId',mlink[1])
        if(wantsView)sessionStorage.setItem('des.pendingModelView','1');else sessionStorage.removeItem('des.pendingModelView')
      }
    }
    check()
    window.addEventListener('hashchange',check)
    return ()=>window.removeEventListener('hashchange',check)
  },[])

  const loadData=useCallback(async()=>{
    if(!session)return
    setLoading(true);setError('');setRunStatsError('');setActionError('')
    // Touch last_active_at once per session load (telemetry — errors swallowed inside touchLastActive)
    if(!lastActiveTouched.current){
      lastActiveTouched.current=true
      touchLastActive(session.user.id)
    }
    try{
      const [mods,profs]=await Promise.all([fetchModels(session.user.id),fetchProfiles(session.user.id)])
      const withLoadingStats = mods.map(model => ({ ...model, statsLoading: true }));
      setModels(withLoadingStats);setProfiles(profs)
      setProfile(profs.find(p=>p.id===session.user.id)||null)
      setLoading(false)

      if(!mods.length){
        return
      }

      try{
        const statsByModel=await fetchRunStatsForModels(mods.map(m=>m.id),session.user.id)
        setModels(mods.map(model=>({
          ...model,
          stats:{...(model.stats||{}),runs:statsByModel[model.id]?.runs??0},
          statsLoading:false,
          statsError:false,
        })))
      }catch(e){
        setRunStatsError(e.message)
        setModels(mods.map(model=>({
          ...model,
          stats:{...(model.stats||{}),runs:null},
          statsLoading:false,
          statsError:true,
        })))
      }
    }catch(e){setError(e.message)}
    finally{setLoading(false)}
  },[session])

  useEffect(()=>{loadData()},[loadData])

  useEffect(()=>{
    const themeUserId=session?.user?.id
    if(!themeUserId||!onThemeChange)return
    let cancelled=false
    fetchUserSettings(themeUserId).then(({settings})=>{
      if(cancelled)return
      const savedTheme=settings?.ui?.theme
      if(savedTheme)onThemeChange(savedTheme)
    }).catch(()=>{})
    return ()=>{cancelled=true}
  },[session?.user?.id,onThemeChange])

  useEffect(()=>{
    if(!session)return
    getPlatformConfig("tier_policies").then(data=>{
      if(data)setTierPolicies(data)
    }).catch(()=>{})
  },[session])

  useEffect(()=>{
    const onKey=e=>{
      if(e.key==='?' && !e.ctrlKey && !e.metaKey && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)){
        e.preventDefault();
        setHelpOpen(v=>!v);
      }
    };
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[])

  const uid=session?.user?.id
  const isAdmin=profile?.isAdmin===true
  const signOut=()=>authSignOut()

  const handleOpenModel = useCallback((model) => {
    setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
    setSignedInThisSession(false);
    welcomeShownRef.current = true;
    if (model.owner_id !== uid && model.visibility === 'public') {
      setModelToFork(model);
      setShowForkConfirm(true);
    } else {
      setOpenId(model.id);
    }
  }, [uid]);

  useEffect(()=>{
    if(!pendingModelId || !session || loading) return
    // "Open as a viewer in Flow" from a published page (#model/<id>?view=1):
    // open the pinned published release in the simplified viewer surface —
    // no copy/fork and no editor. The schedules map comes from the payload
    // snapshot, which the visitor could not read from model_schedules.
    if(pendingModelView){
      let cancelled=false
      fetchPublishedModel(pendingModelId)
        .then(payload=>{
          if(cancelled) return
          setPendingModelId(null); setPendingModelView(false)
          sessionStorage.removeItem('des.pendingModelId'); sessionStorage.removeItem('des.pendingModelView')
          if(window.location.hash.startsWith('#model/')) window.location.hash=''
          if(!payload) return
          setPublishedViewer({
            model: {
              ...(payload.model || {}),
              id: payload.model_id || pendingModelId,
              name: payload.title || payload.model?.name || 'Published model',
              description: payload.description || payload.summary || payload.model?.description || '',
              exposedParams: Array.isArray(payload.exposed_params) ? payload.exposed_params : [],
              access: {},
              owner_id: payload.owner_id || null,
              visibility: 'public',
            },
            schedulesMap: buildPublishedSchedulesMap(payload.schedules || []),
          })
        })
        .catch(()=>{ if(!cancelled){ setPendingModelId(null); setPendingModelView(false); if(window.location.hash.startsWith('#model/')) window.location.hash='' } })
      return ()=>{ cancelled=true }
    }
    const target=models.find(m=>m.id===pendingModelId)
    if(target){
      handleOpenModel(target)
      setPendingModelId(null)
      if(window.location.hash.startsWith('#model/')) window.location.hash=''
      return
    }
    // Not in the visitor's own library. It may be a PUBLISHED model they have
    // come to copy. Publishing is independent of `visibility` (ADR-022), so
    // a published model is not necessarily in the community list either —
    // without this, "Open in Flow" on a published-but-unlisted model would
    // silently do nothing.
    let cancelled=false
    fetchPublishedModel(pendingModelId)
      .then(payload=>{
        if(cancelled) return
        if(!payload){ setPendingModelId(null); if(window.location.hash.startsWith('#model/')) window.location.hash=''; return }
        setModelToCopy(payload)
        setShowCopyConfirm(true)
      })
      .catch(()=>{ if(!cancelled){ setPendingModelId(null); if(window.location.hash.startsWith('#model/')) window.location.hash='' } })
    return ()=>{ cancelled=true }
  },[pendingModelId,pendingModelView,session,loading,models,handleOpenModel])

  const confirmFork = useCallback(async () => {
    if (!modelToFork || !uid) return;
    setLoading(true);setError('');setShowForkConfirm(false);
    try {
      const newModel = await forkModel(modelToFork.id, uid, `Fork of ${modelToFork.name}`);
      await loadData();
      setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
      setOpenId(newModel.id);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
      setModelToFork(null);
    }
  }, [modelToFork, uid, loadData]);

  const cancelFork = useCallback(() => {
    setShowForkConfirm(false);
    setModelToFork(null);
  }, []);

  // "Open in Flow" on a published model the visitor cannot otherwise see:
  // take a copy. The published payload carries the model definition (the
  // whitelisted model JSON), so the copy is made from that — not from the
  // owner's row, which the visitor cannot read.
  const confirmCopy = useCallback(async () => {
    if (!modelToCopy || !uid) return;
    setLoading(true);setError('');setShowCopyConfirm(false);
    try {
      const saved = await saveModel({
        // The model's own fields first, so nothing in the payload can
        // override the identity and ownership fields below.
        ...inlineSchedulesForExport(modelToCopy.model || {}, modelToCopy.schedules || []),
        name: modelToCopy.title || 'Copied model',
        description: modelToCopy.description || modelToCopy.summary || '',
        visibility: 'private',
        access: {},
      }, uid);
      await loadData();
      setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
      setOpenId(saved.id);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
      setModelToCopy(null);
      setPendingModelId(null);
      if(window.location.hash.startsWith('#model/')) window.location.hash=''
    }
  }, [modelToCopy, uid, loadData]);

  const cancelCopy = useCallback(() => {
    setShowCopyConfirm(false);
    setModelToCopy(null);
    setPendingModelId(null);
    if(window.location.hash.startsWith('#model/')) window.location.hash=''
  }, []);

  const handleImportFile = useCallback((jsonText, name, desc) => {
    if (!uid) return;

    setImportStatus({ state: "loading", message: `Importing ${name || "model"}...` });
    try {
      const payload = JSON.parse(jsonText);
      const importedModel = extractImportedModelPayload(payload);
      const importedValidation = validateModel(importedModel);

      importedModel.name = name || importedModel.name;
      importedModel.description = desc || importedModel.description;

      saveModel(importedModel, uid)
        .then(async saved => {
          await loadData();
          if (importedValidation.errors.length > 0) {
            setImportStatus({
              state: "warning",
              message: "Imported with validation errors — fix them in the editor before running.",
              items: importedValidation.errors.map(e => `[${e.code}] ${e.message}`),
            });
          } else {
            setImportStatus({
              state: importedValidation.warnings.length ? "warning" : "success",
              message: importedValidation.warnings.length
                ? "Imported with validation warnings."
                : "Model imported successfully.",
              items: importedValidation.warnings.map(w => `[${w.code}] ${w.message}`),
            });
          }
          setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
          setOpenId(saved.id);
        })
        .catch(e => {
          setImportStatus({
            state: "error",
            message: `Import failed: ${e.message}`,
          });
        });
    } catch (e) {
      setImportStatus({
        state: "error",
        message: `Import failed: ${e.message}`,
      });
    }
  }, [uid, loadData]);

  const handlePasteJsonImport = useCallback(async (text, name, desc, onSuccess, onError) => {
    if (!uid) return;
    setImportStatus({ state: "loading", message: "Validating JSON..." });
    try {
      const payload = JSON.parse(text);
      const importedModel = extractImportedModelPayload(payload);
      const importedValidation = validateModel(importedModel);
      importedModel.name = name || importedModel.name;
      importedModel.description = desc || importedModel.description;
      const saved = await saveModel(importedModel, uid);
      await loadData();
      if (importedValidation.errors.length > 0) {
        setImportStatus({
          state: "warning",
          message: "Imported with validation errors — fix them in the editor before running.",
          items: importedValidation.errors.map(e => `[${e.code}] ${e.message}`),
        });
      } else {
        setImportStatus({
          state: importedValidation.warnings.length ? "warning" : "success",
          message: importedValidation.warnings.length
            ? "Imported with validation warnings."
            : "Model imported successfully.",
          items: importedValidation.warnings.map(w => `[${w.code}] ${w.message}`),
        });
      }
      onSuccess?.();
      setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
      setOpenId(saved.id);
    } catch (e) {
      const errorMsg = e instanceof SyntaxError ? `Invalid JSON: ${e.message}` : `Import failed: ${e.message}`;
      setImportStatus({ state: "error", message: errorMsg });
      onError?.(errorMsg);
    }
  }, [uid, loadData]);

  const handleStartTemplate = useCallback(async (template) => {
    if(!uid)return;
    setLoading(true);setError('');
    try{
      const payload=modelPayloadFromTemplate(template);
      const saved=await saveModel(payload, uid);
      await loadData();
      setOpenModelOptions({ initialTab: "execute", autoRun: true, showStarterGuide: false });
      setOpenId(saved.id);
    }catch(e){
      setError(e.message);
    }finally{
      setLoading(false);
    }
  },[uid,loadData]);

  const handleDeleteModel = useCallback(async (model) => {
    if(!model||!uid)return;
    if(!(await confirm(`Delete '${model.name}'? This cannot be undone.`)))return;
    setActionError('');
    const result=await deleteModel(model.id,uid);
    if(!result.ok){
      setActionError(result.error||"Delete failed.");
      return;
    }
    setModels(current=>current.filter(m=>m.id!==model.id));
  },[uid,confirm]);

  const handleUpdateModelTags = useCallback(async (model, nextTags) => {
    if(!model||!uid)return{ok:false,error:"Not signed in."};
    setActionError('');
    try{
      await updateModelTags(model.id, uid, nextTags);
      setModels(current=>current.map(m=>m.id===model.id ? { ...m, tags: nextTags } : m));
      return{ok:true};
    }catch(e){
      setActionError(e.message);
      return{ok:false,error:e.message};
    }
  },[uid]);

  const handleCopyModel = useCallback(async (model) => {
    if(!model||!uid)return;
    setLoading(true);setActionError('');
    try{
      const copy=await forkModel(model.id,uid,`Copy of ${model.name}`);
      await loadData();
      setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
      setOpenId(copy.id);
    }catch(e){
      setActionError(e.message);
    }finally{
      setLoading(false);
    }
  },[uid,loadData]);


  if(loading && !session && !publicRoute)return(
    <div style={{background:C.bg,minHeight:'100vh',display:'flex',alignItems:'center',justifyContent:'center',color:C.muted,fontFamily:FONT,fontSize:13}}>
      <style>{`@import url('${GOOGLE_FONT_URL}');`}</style>
      Loading...
    </div>
  )

  if(error && !session && !publicRoute)return(
    <div style={{background:C.bg,minHeight:'100vh',display:'flex',alignItems:'center',justifyContent:'center',color:C.red,fontFamily:FONT,fontSize:13,padding:24,textAlign:'center'}}>
      ERROR: {error}
    </div>
  )

  // Strict role check — the legacy Remove flow wrote access[uid]="none",
  // which is truthy and used to keep removed collaborators' models listed.
  const myModels=models.filter(m=>m.owner_id===uid||['viewer','editor'].includes(m.access?.[uid]))
  const pubModels=models.filter(m=>m.visibility==='public'&&m.owner_id!==uid)
  const communityModels=models.filter(m=>m.visibility==='public')

  if(shareToken){
    return <DashboardView token={shareToken} onBack={()=>{setShareToken(null);window.location.hash=''}} />
  }

  if(publicRoute){
    return publicRoute.kind==='model'
      ? <PublicModelPage key={publicRoute.modelId} modelId={publicRoute.modelId} onBack={()=>{setPublicRoute(null);window.location.hash=''}} onOpenInFlow={id=>{window.location.hash=`#model/${id}`}}/>
      : <PublicGallery onBack={()=>{setPublicRoute(null);window.location.hash=''}} onOpenModel={id=>{window.location.hash=`#/published/${id}`}}/>
  }

  if(session && publishedViewer){
    return (
      <div style={{background:C.bg,minHeight:'100vh'}}>
        <StakeholderView
          model={publishedViewer.model}
          plan={profile?.plan || 'free'}
          isAdmin={isAdmin}
          tierPolicies={tierPolicies || undefined}
          schedulesMap={publishedViewer.schedulesMap}
          subtitle="Published model — you are viewing the published release in Flow. Change the settings below and run the simulation."
          onBack={()=>{
            setPublishedViewer(null)
            if(window.location.hash.startsWith('#model/')) window.location.hash=''
          }}
        />
      </div>
    )
  }

  if(pendingImport){
    const importTarget=pendingImport.targetId?models.find(m=>m.id===pendingImport.targetId)||null:null
    const clearImport=()=>{
      setPendingImport(null)
      if(window.location.hash.startsWith('#import'))window.location.hash=''
    }
    return (
      <ImportPreview
        model={pendingImport.model}
        errors={pendingImport.errors}
        warnings={pendingImport.warnings}
        user={session?.user||null}
        targetId={pendingImport.targetId}
        target={canEditModel(importTarget,uid)?importTarget:null}
        onUpdate={async()=>{
          // Keep what is being replaced as a version, so the update can be undone.
          const version=await getNextVersion(importTarget.id)
          await createVersion(importTarget.id,uid,{
            version,
            name:`Before update from AI app (v${version})`,
            notes:'Saved automatically before the model was replaced by an import from an AI app.',
            modelJson:importTarget,
            isStructural:true,
          })
          const saved=await saveModel(buildModelUpdateFromImport(importTarget,pendingImport.model),uid)
          await loadData()
          clearImport()
          setOpenId(saved.id)
        }}
        onSave={async()=>{
          const normalised=extractImportedModelPayload(pendingImport.model)
          normalised.name=pendingImport.model.name||normalised.name||'Imported Model'
          const saved=await saveModel(normalised,uid)
          await loadData()
          setPendingImport(null)
          if(window.location.hash.startsWith('#import'))window.location.hash=''
          setOpenId(saved.id)
        }}
        onDismiss={()=>{
          setPendingImport(null)
          if(window.location.hash.startsWith('#import'))window.location.hash=''
        }}
      />
    )
  }

  if(showAdmin){
    return (
      <div style={{background:C.bg,minHeight:'100vh'}}>
        <style>{`*{box-sizing:border-box;margin:0;padding:0;}@import url('${GOOGLE_FONT_URL}');`}</style>
        <AppNavBar
          profile={profile} isAdmin={isAdmin} isAdminActive={true}
          onHelpOpen={() => setHelpOpen(true)}
          onSettings={() => { setShowAdmin(false); setShowSettings(true); }}
          onAdmin={() => setShowAdmin(false)}
          onSignOut={signOut}
          userId={uid ?? null} currentPage="admin"
        />
        <AdminPanel userId={uid} isAdmin={true} onClose={()=>setShowAdmin(false)} />
        {helpOpen && <HelpAssistant isOpen={helpOpen} onClose={() => setHelpOpen(false)} currentModel={null} currentTab={null} currentView="admin" validation={null} />}
      </div>
    );
  }

  if(showSettings){
    return (
      <div style={{background:C.bg,minHeight:'100vh'}}>
        <style>{`*{box-sizing:border-box;margin:0;padding:0;}@import url('${GOOGLE_FONT_URL}');`}</style>
        <AppNavBar
          profile={profile} isAdmin={isAdmin} isAdminActive={false}
          onHelpOpen={() => setHelpOpen(true)}
          onSettings={() => setShowSettings(false)}
          onAdmin={() => { setShowSettings(false); setShowAdmin(true); }}
          onSignOut={signOut}
          userId={uid ?? null} currentPage="settings"
        />
        <UserSettingsPanel userId={uid} plan={profile?.plan} onClose={()=>setShowSettings(false)} onThemeChange={onThemeChange} />
        {helpOpen && <HelpAssistant isOpen={helpOpen} onClose={() => setHelpOpen(false)} currentModel={null} currentTab={null} currentView="settings" validation={null} />}
      </div>
    );
  }

  if(openId){
    const model = models.find(m => m.id === openId) || localModel;
    const isLocal = !session && model?.id?.startsWith('local_');
    // Local (signed-out) models are always fully editable by whoever holds
    // the browser; cloud models gate on ownership and the access-map role.
    const accessRole = model?.access?.[uid];
    const isOwner = isLocal || model?.owner_id === uid;
    const canEdit = isOwner || accessRole === 'editor';
    // Viewer-role users get the simplified stakeholder surface (run + curated
    // settings + results) instead of the modelling environment.
    const isViewer = !isOwner && accessRole === 'viewer';
    const parentModel = model?.parentModelId ? models.find(m => m.id === model.parentModelId) : null;
    const childScenarios = models.filter(m => m.parentModelId === openId);
    return(
      <div style={{background:C.bg,minHeight:'100vh'}}>
        <style>{`*{box-sizing:border-box;margin:0;padding:0;}@import url('${GOOGLE_FONT_URL}');@keyframes spin{to{transform:rotate(360deg)}}`}</style>
        <AppNavBar
          profile={profile} isAdmin={isAdmin} isAdminActive={false}
          onHelpOpen={() => setHelpOpen(true)}
          onSettings={() => { setOpenId(null); setLocalModel(null); setShowSettings(true); }}
          onAdmin={() => { setOpenId(null); setLocalModel(null); setShowAdmin(true); }}
          onSignOut={signOut}
          userId={uid ?? null} currentPage={`model/${openId}`}
        />
        <ErrorBoundary
          title="Model view crashed"
          message="This model could not render. Return to the library and reopen it."
          onReset={()=>{
            setOpenId(null);
            setLocalModel(null);
            setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
          }}
        >
          {isViewer ? (
            <StakeholderView
              model={model}
              plan={profile?.plan || 'free'}
              isAdmin={isAdmin}
              tierPolicies={tierPolicies || undefined}
              onBack={()=>{
                setOpenId(null);
                setLocalModel(null);
                welcomeShownRef.current = true;
                setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
              }}
            />
          ) : (
          <ModelDetail modelId={openId}
            modelData={model}
            initialTab={openModelOptions.initialTab}
            onBack={()=>{
              setOpenId(null);
              setLocalModel(null);
              welcomeShownRef.current = true;
              setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
            }}
            onRefresh={loadData}
            onLatestVersionChange={(ver) => setModels(prev => prev.map(m => m.id === openId ? { ...m, latestVersion: ver ?? 0 } : m))}
            overrides={{
              autoRun: openModelOptions.autoRun,
              showStarterGuide: openModelOptions.showStarterGuide,
              isOwner, canEdit, profiles, userId: isLocal ? null : uid, isAdmin, plan: profile?.plan || 'free', tierPolicies: tierPolicies || undefined,
              onHelpOpen: () => setHelpOpen(true),
              onSave: isLocal
                ? async (m) => saveLocalModel(m)
                : async (m) => { const saved = await saveModel(m, uid); await loadData(); return saved; },
              onSetVisibility: (id, vis) => setVisibility(id, vis, uid),
              onSetAccess: (id, acc) => setAccess(id, acc, uid),
              parentModel: parentModel || null,
              childScenarios,
              onOpenScenario: (scenario) => {
                setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: false });
                setSignedInThisSession(false);
                welcomeShownRef.current = true;
                setOpenId(scenario.id);
              },
              onOpenParent: parentModel ? () => {
                setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: false });
                setSignedInThisSession(false);
                welcomeShownRef.current = true;
                setOpenId(parentModel.id);
              } : undefined,
              onExitToTemplates: () => {
                setOpenId(null);
                setLocalModel(null);
                setOpenModelOptions({ initialTab: undefined, autoRun: false, showStarterGuide: true });
                setLibraryTab('templates');
              },
            }}
          />
          )}
        </ErrorBoundary>
        {helpOpen && (
          <HelpAssistant
            isOpen={helpOpen}
            onClose={() => setHelpOpen(false)}
            currentModel={model}
            currentTab={null}
            currentView="model-detail"
            validation={null}
          />
        )}
      </div>
    )
  }

  if(session && isRecoverySession){
    return <AuthShell isRecoverySession onRecoveryComplete={()=>setIsRecoverySession(false)} signOut={signOut}/>;
  }

  if(session && profile?.suspended){
    return(
      <div style={{background:C.bg,minHeight:'100vh',color:C.text,fontFamily:FONT}}>
        <div style={{background:C.surface,borderBottom:`1px solid ${C.border}`,padding:'0 24px',display:'flex',alignItems:'center',height:52}}>
          <div>
            <div style={{fontWeight:700,fontSize:14,color:C.accent,letterSpacing:2,fontFamily:FONT,lineHeight:1.1}}>flow</div>
          </div>
        </div>
        <div style={{maxWidth:480,margin:'0 auto',padding:'60px 24px',textAlign:'center'}}>
          <div style={{fontSize:18,fontWeight:700,color:C.red,marginBottom:12}}>Account Suspended</div>
          <div style={{fontSize:13,color:C.muted,lineHeight:1.7,marginBottom:24}}>
            Your account has been suspended. Please contact support if you believe this is an error.
          </div>
          <button type="button" onClick={signOut}
            style={{background:C.surfaceHover,border:`1px solid ${C.border}`,borderRadius:5,color:C.muted,fontFamily:FONT,fontSize:12,padding:'8px 20px',cursor:'pointer',fontWeight:600}}>
            Sign Out
          </button>
        </div>
      </div>
    )
  }

  if(!session){
    return <AuthShell isRecoverySession={false} signOut={signOut}/>;
  }

  return(
    <div style={{background:C.bg,minHeight:'100vh',color:C.text,fontFamily:FONT}}>
      <style>{`*{box-sizing:border-box;margin:0;padding:0;}::-webkit-scrollbar{width:6px;}::-webkit-scrollbar-track{background:${C.bg};}::-webkit-scrollbar-thumb{background:${C.border};border-radius:3px;}@import url('${GOOGLE_FONT_URL}');`}</style>
      <AppNavBar
        profile={profile}
        isAdmin={isAdmin}
        isAdminActive={showAdmin}
        onHelpOpen={() => setHelpOpen(true)}
        onSettings={() => setShowSettings(true)}
        onAdmin={() => { setShowAdmin(true); setOpenId(null); }}
        onSignOut={signOut}
        userId={uid ?? null}
        currentPage={openId ? `model/${openId}` : shareToken ? `share/${shareToken}` : 'library'}
      />
      {actionError && (
        <div role="alert" style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,padding:'8px 20px',background:C.red+'18',borderBottom:`1px solid ${C.red}44`,color:C.red,fontFamily:FONT,fontSize:12}}>
          <span>{actionError}</span>
          <button type="button" aria-label="Dismiss error" onClick={()=>setActionError('')} style={{background:'none',border:'none',color:C.red,cursor:'pointer',fontSize:14,lineHeight:1}}>✕</button>
        </div>
      )}
      <ModelLibrary
        modelsLoading={loading}
        signedInThisSession={signedInThisSession && !welcomeShownRef.current}
        onWelcomeShown={() => { welcomeShownRef.current = true; setSignedInThisSession(false); }}
        onHelpOpen={() => setHelpOpen(true)}
        myModels={myModels}
        pubModels={pubModels}
        communityModels={communityModels}
        profiles={profiles}
        currentUserId={uid}
        onOpenModel={handleOpenModel}
        onDeleteModel={handleDeleteModel}
        onCopyModel={handleCopyModel}
        onTagsChange={handleUpdateModelTags}
        onStartTemplate={handleStartTemplate}
        onCreateNewModel={async (name, desc, modelData, options = {}) => {
          const nextOptions = {
            initialTab: options.initialTab,
            autoRun: options.autoRun === true,
            showStarterGuide: options.showStarterGuide !== false,
          };
          if (modelData && typeof modelData === 'object') {
            modelData.name = name || modelData.name;
            modelData.description = desc || modelData.description;
            const saved = await saveModel(modelData, uid);
            await loadData();
            setOpenModelOptions(nextOptions);
            setOpenId(saved.id);
            return saved;
          } else {
            const fallbackName = `Untitled model (${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})`;
            const m = await saveModel({name: name?.trim() || fallbackName, description: desc, entityTypes: [], stateVariables: [], bEvents: [], cEvents: [], queues: []}, uid);
            await loadData();
            setOpenModelOptions(nextOptions);
            setOpenId(m.id);
            return m;
          }
        }}
        onImportFile={handleImportFile}
        onPasteJsonImport={handlePasteJsonImport}
        tab={libraryTab}
        onTabChange={setLibraryTab}
      />
      <ModalShell
        isOpen={showForkConfirm && !!modelToFork}
        onClose={cancelFork}
        title="Run Public Model"
        width="min(400px, 90vw)"
        footer={<>
          <Btn variant="ghost" onClick={cancelFork}>Cancel</Btn>
          <Btn variant="primary" onClick={confirmFork}>Fork &amp; Run</Btn>
        </>}
      >
        <p style={{fontSize:13,color:C.muted}}>To run "{modelToFork?.name}", a private copy will be created in your library. You will own this copy and its run history.</p>
      </ModalShell>
      <ModalShell
        isOpen={showCopyConfirm && !!modelToCopy}
        onClose={cancelCopy}
        title="Copy this published model"
        width="min(440px, 90vw)"
        footer={<>
          <Btn variant="ghost" onClick={cancelCopy}>Cancel</Btn>
          <Btn variant="primary" onClick={confirmCopy}>Copy &amp; Open</Btn>
        </>}
      >
        <p style={{fontSize:13,color:C.muted,lineHeight:1.6}}>
          To open &quot;{modelToCopy?.title}&quot; in Flow, a private copy will be created in your
          library. You will own this copy and its run history. The author keeps their own.
        </p>
      </ModalShell>
      {confirmDialog}
      {helpOpen && (
        <HelpAssistant
          isOpen={helpOpen}
          onClose={() => setHelpOpen(false)}
          currentModel={openId ? (models.find(m => m.id === openId) || localModel) : null}
          currentTab={libraryTab}
          currentView={openId ? 'model-detail' : 'library'}
          validation={null}
        />
      )}
    </div>
  )
}
