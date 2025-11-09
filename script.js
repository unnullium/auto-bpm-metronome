(function(){
  'use strict';

  /**
   * メトロノーム：精度重視のスケジューラ
   * - Web Audio の time を基準に短期スケジューリング
   * - 先読み: scheduleAheadTime / チェック間隔: lookahead
   */
  const lookaheadMs = 25; // スケジューラのチェック間隔
  const scheduleAheadTimeSec = 0.1; // 何秒先までスケジュールするか
  const BASE_BPM_MIN = 10;
  const BASE_BPM_MAX = 300;
  const PCT_MIN = 10;
  const PCT_MAX = 300;

  const el = {
    startBpm: document.getElementById('startBpm'),
    targetBpm: document.getElementById('targetBpm'),
    bpmStep: document.getElementById('bpmStep'),
    measuresPerStep: document.getElementById('measuresPerStep'),
    beatsPerMeasure: document.getElementById('beatsPerMeasure'),
    subdivisions: document.getElementById('subdivisions'),
    accentToggleButtons: document.getElementById('accentToggleButtons'),
    subdivisionVolumesContainer: document.getElementById('subdivisionVolumesContainer'),
    accentVolume: document.getElementById('accentVolume'),
    accentVolumeValue: document.getElementById('accentVolumeValue'),
    volume: document.getElementById('volume'),
    volumeValue: document.getElementById('volumeValue'),
    loop: document.getElementById('loop'),
    bpmLock: document.getElementById('bpmLock'),
    progress: document.getElementById('progress'),
    vizRing: document.getElementById('vizRing'),
    vizCenterBpm: document.getElementById('vizCenterBpm'),
    vizCenterTempo: document.getElementById('vizCenterTempo'),
    bpmRange: document.getElementById('bpmRange'),
    bpmRangeFill: document.getElementById('bpmRangeFill'),
    thumbStart: document.getElementById('thumbStart'),
    thumbTarget: document.getElementById('thumbTarget'),
    bpmLabelStart: document.getElementById('bpmLabelStart'),
    bpmLabelTarget: document.getElementById('bpmLabelTarget'),
    bpmLabelCurrent: document.getElementById('bpmLabelCurrent'),
    totalTimeDisplay: document.getElementById('totalTimeDisplay'),
    startStopBtn: document.getElementById('startStopBtn'),
    baseBpm: document.getElementById('baseBpm'),
    baseBpmMinus5: document.getElementById('baseBpmMinus5'),
    baseBpmMinus1: document.getElementById('baseBpmMinus1'),
    baseBpmPlus1: document.getElementById('baseBpmPlus1'),
    baseBpmPlus5: document.getElementById('baseBpmPlus5'),
    presetsList: document.getElementById('presetsList'),
    favoritesList: document.getElementById('favoritesList'),
    addFavoriteBtn: document.getElementById('addFavoriteBtn'),
    tabFavorites: document.getElementById('tabFavorites'),
    tabPresets: document.getElementById('tabPresets'),
    tabPanelFavorites: document.getElementById('tabPanelFavorites'),
    tabPanelPresets: document.getElementById('tabPanelPresets'),
    metronomePanel: document.querySelector('.metronome-panel'),
  };

  const state = {
    ctx: null,
    masterGain: null,
    limiter: null,
    makeupGain: null,
    nextNoteTime: 0,
    isPlaying: false,
    currentBpm: 80,
    startBpm: 100,
    targetBpm: 140,
    bpmStep: 5,
    measuresPerStep: 4,
    beatsPerMeasure: 4,
    subdivisionsPerBeat: 4,
    loop: true,
    subdivisionVolumes: [1.0, 0.75, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], // 各subdivisionのボリューム（最大8個）
    accentVolume: 1.0, // アクセントのボリューム
    volume: 4,
    baseBpm: 80,
    currentBeatInMeasure: 0,
    currentMeasureCount: 0,
    timerId: null,
    rafId: null,
    currentSubdivision: 0,
    pendingBpm: null,
    bpmLocked: false,
    displayBeat: 1,
    displayMeasure: 1,
    displayProgress: 1,
    presets: [],
    favorites: [],
  };

  const LS_KEY = 'metronome_auto_bpm_settings_v1';
  const PRESETS_KEY = 'metronome_auto_bpm_presets_v1';
  const FAVORITES_KEY = 'metronome_auto_bpm_favorites_v1';

  function loadPresets() {
    try {
      const raw = localStorage.getItem(PRESETS_KEY);
      state.presets = raw ? JSON.parse(raw) : [];
      if (state.presets.length > 10) state.presets = state.presets.slice(0, 10);
    } catch (_) { state.presets = []; }
    renderPresets();
  }
  function savePresets() {
    try {
      localStorage.setItem(PRESETS_KEY, JSON.stringify(state.presets));
    } catch (err) {
      console.error('Failed to save presets:', err);
      // 容量制限などのエラーは無視（ユーザーには通知しない）
    }
  }
  function loadFavorites() {
    try {
      const raw = localStorage.getItem(FAVORITES_KEY);
      state.favorites = raw ? JSON.parse(raw) : [];
    } catch (_) { state.favorites = []; }
    renderFavorites();
  }
  function saveFavorites() {
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(state.favorites));
    } catch (err) {
      console.error('Failed to save favorites:', err);
    }
  }
  function settingsSnapshot() {
    return {
      baseBpm: clampNum(parseFloat(el.baseBpm?.textContent || '80'), BASE_BPM_MIN, BASE_BPM_MAX),
      startBpm: clampNum(parseFloat(el.startBpm.value), PCT_MIN, PCT_MAX),
      targetBpm: clampNum(parseFloat(el.targetBpm.value), PCT_MIN, PCT_MAX),
      bpmStep: clampNum(parseFloat(el.bpmStep.value), 1, 100),
      measuresPerStep: clampInt(parseInt(el.measuresPerStep.value, 10), 1, 64),
      beatsPerMeasure: clampInt(parseInt(el.beatsPerMeasure.value, 10), 1, 8),
      subdivisionsPerBeat: clampInt(parseInt(el.subdivisions?.value || '4', 10), 1, 8),
      loop: el.loop?.getAttribute('aria-pressed') === 'true',
    };
  }
  function presetEquals(a, b) {
    const keys = ['baseBpm','startBpm','targetBpm','bpmStep','measuresPerStep','beatsPerMeasure','subdivisionsPerBeat','loop'];
    return keys.every(k => Number(a[k]) === Number(b[k]));
  }
  function formatPreset(p) {
    return `BPM:${Number(p.baseBpm).toFixed(1)} / ${p.startBpm}%→${p.targetBpm}% step:${p.bpmStep}% / R:${p.measuresPerStep} B:${p.beatsPerMeasure} P:${p.subdivisionsPerBeat}`;
  }
  function saveCurrentAsPreset() {
    const snap = settingsSnapshot();
    // 既存同一を先頭に移動
    const idx = state.presets.findIndex(pr => presetEquals(pr, snap));
    if (idx >= 0) {
      const [exist] = state.presets.splice(idx, 1);
      state.presets.unshift(exist);
    } else {
      state.presets.unshift(snap);
      // 上限10件
      if (state.presets.length > 10) state.presets.length = 10;
    }
    savePresets();
    renderPresets();
  }
  function renderPresets() {
    if (!el.presetsList) return;
    el.presetsList.innerHTML = '';
    state.presets.forEach((p, i) => {
      const item = document.createElement('div');
      item.className = 'presets__item';
      item.setAttribute('data-index', String(i));
      
      const content = document.createElement('div');
      content.className = 'presets__item-content';
      
      const bpm = document.createElement('div');
      bpm.className = 'presets__item-bpm';
      bpm.textContent = `${Number(p.baseBpm).toFixed(1)} BPM`;
      
      const tempo = document.createElement('div');
      tempo.className = 'presets__item-tempo';
      tempo.textContent = `${p.startBpm}% → ${p.targetBpm}% / step: ${p.bpmStep}%`;
      
      const settings = document.createElement('div');
      settings.className = 'presets__item-settings';
      
      const repeat = document.createElement('div');
      repeat.className = 'presets__item-setting';
      repeat.textContent = `R: ${p.measuresPerStep}`;
      
      const beat = document.createElement('div');
      beat.className = 'presets__item-setting';
      beat.textContent = `B: ${p.beatsPerMeasure}`;
      
      const pattern = document.createElement('div');
      pattern.className = 'presets__item-setting';
      pattern.textContent = `P: ${p.subdivisionsPerBeat}`;
      
      settings.appendChild(repeat);
      settings.appendChild(beat);
      settings.appendChild(pattern);
      
      content.appendChild(bpm);
      content.appendChild(tempo);
      content.appendChild(settings);
      
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'presets__item-delete';
      deleteBtn.setAttribute('aria-label', '削除');
      deleteBtn.innerHTML = '×';
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(item.getAttribute('data-index') || '-1', 10);
        if (idx >= 0 && idx < state.presets.length) {
          state.presets.splice(idx, 1);
          savePresets();
          renderPresets();
        }
      });
      
      item.addEventListener('click', (e) => {
        if (e.target.closest('.presets__item-delete')) return;
        applyPreset(p);
      });
      
      item.appendChild(content);
      item.appendChild(deleteBtn);
      el.presetsList.appendChild(item);
    });
  }
  function applyPreset(p) {
    // フォームへ反映（カードに表示されている情報のみ）
    if (el.baseBpm) el.baseBpm.textContent = Number(p.baseBpm).toFixed(1);
    el.startBpm.value = String(p.startBpm);
    el.targetBpm.value = String(p.targetBpm);
    el.bpmStep.value = String(p.bpmStep);
    el.measuresPerStep.value = String(p.measuresPerStep);
    el.beatsPerMeasure.value = String(p.beatsPerMeasure);
    if (el.subdivisions) el.subdivisions.value = String(p.subdivisionsPerBeat);
    if (el.loop) el.loop.setAttribute('aria-pressed', String(!!p.loop));
    // 正規化と表示更新
    normalizeStartTarget();
    updateBpmRangeThumbs();
    applyInputsToState();
    saveSettings();
  }
  function toggleFavorite() {
    const snap = settingsSnapshot();
    const idx = state.favorites.findIndex(fav => presetEquals(fav, snap));
    if (idx >= 0) {
      // 既に存在する場合は削除
      state.favorites.splice(idx, 1);
    } else {
      // 存在しない場合は追加
      state.favorites.unshift(snap);
    }
    saveFavorites();
    renderFavorites();
    updateFavoriteButtonState();
  }
  function updateFavoriteButtonState() {
    if (!el.addFavoriteBtn) return;
    const snap = settingsSnapshot();
    const isFavorite = state.favorites.some(fav => presetEquals(fav, snap));
    const icon = el.addFavoriteBtn.querySelector('.material-icons');
    if (icon) {
      icon.textContent = isFavorite ? 'star' : 'star_border';
    }
    if (isFavorite) {
      el.addFavoriteBtn.classList.add('btn--favorite--active');
      el.addFavoriteBtn.setAttribute('aria-pressed', 'true');
      el.addFavoriteBtn.setAttribute('title', 'お気に入りから削除');
    } else {
      el.addFavoriteBtn.classList.remove('btn--favorite--active');
      el.addFavoriteBtn.setAttribute('aria-pressed', 'false');
      el.addFavoriteBtn.setAttribute('title', 'お気に入りに追加');
    }
  }
  function renderFavorites() {
    if (!el.favoritesList) return;
    const sortedFavorites = [...state.favorites];
    
    // 複数条件で自動ソート（BPM、開始%、目標%、ステップ、リピート、ビート、パターンの順）
    sortedFavorites.sort((a, b) => {
      if (a.baseBpm !== b.baseBpm) return a.baseBpm - b.baseBpm;
      if (a.startBpm !== b.startBpm) return a.startBpm - b.startBpm;
      if (a.targetBpm !== b.targetBpm) return a.targetBpm - b.targetBpm;
      if (a.bpmStep !== b.bpmStep) return a.bpmStep - b.bpmStep;
      if (a.measuresPerStep !== b.measuresPerStep) return a.measuresPerStep - b.measuresPerStep;
      if (a.beatsPerMeasure !== b.beatsPerMeasure) return a.beatsPerMeasure - b.beatsPerMeasure;
      return a.subdivisionsPerBeat - b.subdivisionsPerBeat;
    });
    
    el.favoritesList.innerHTML = '';
    sortedFavorites.forEach((f, i) => {
      const item = document.createElement('div');
      item.className = 'favorites__item';
      item.setAttribute('data-index', String(state.favorites.indexOf(f)));
      
      const content = document.createElement('div');
      content.className = 'favorites__item-content';
      
      const bpm = document.createElement('div');
      bpm.className = 'favorites__item-bpm';
      bpm.textContent = `${Number(f.baseBpm).toFixed(1)} BPM`;
      
      const tempo = document.createElement('div');
      tempo.className = 'favorites__item-tempo';
      tempo.textContent = `${f.startBpm}% → ${f.targetBpm}% / step: ${f.bpmStep}%`;
      
      const settings = document.createElement('div');
      settings.className = 'favorites__item-settings';
      
      const repeat = document.createElement('div');
      repeat.className = 'favorites__item-setting';
      repeat.textContent = `R: ${f.measuresPerStep}`;
      
      const beat = document.createElement('div');
      beat.className = 'favorites__item-setting';
      beat.textContent = `B: ${f.beatsPerMeasure}`;
      
      const pattern = document.createElement('div');
      pattern.className = 'favorites__item-setting';
      pattern.textContent = `P: ${f.subdivisionsPerBeat}`;
      
      settings.appendChild(repeat);
      settings.appendChild(beat);
      settings.appendChild(pattern);
      
      content.appendChild(bpm);
      content.appendChild(tempo);
      content.appendChild(settings);
      
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'favorites__item-delete';
      deleteBtn.setAttribute('aria-label', '削除');
      deleteBtn.innerHTML = '×';
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = state.favorites.indexOf(f);
        if (idx >= 0 && idx < state.favorites.length) {
          state.favorites.splice(idx, 1);
          saveFavorites();
          renderFavorites();
          updateFavoriteButtonState();
        }
      });
      
      item.addEventListener('click', (e) => {
        if (e.target.closest('.favorites__item-delete')) return;
        applyFavorite(f);
      });
      
      item.appendChild(content);
      item.appendChild(deleteBtn);
      el.favoritesList.appendChild(item);
    });
    updateFavoriteButtonState();
  }
  function applyFavorite(f) {
    // フォームへ反映（カードに表示されている情報のみ）
    if (el.baseBpm) el.baseBpm.textContent = Number(f.baseBpm).toFixed(1);
    el.startBpm.value = String(f.startBpm);
    el.targetBpm.value = String(f.targetBpm);
    el.bpmStep.value = String(f.bpmStep);
    el.measuresPerStep.value = String(f.measuresPerStep);
    el.beatsPerMeasure.value = String(f.beatsPerMeasure);
    if (el.subdivisions) el.subdivisions.value = String(f.subdivisionsPerBeat);
    if (el.loop) {
      el.loop.setAttribute('aria-pressed', String(!!f.loop));
      const icon = el.loop.querySelector('.material-icons');
      if (icon) icon.textContent = 'repeat';
    }
    // 正規化と表示更新
    normalizeStartTarget();
    updateBpmRangeThumbs();
    applyInputsToState();
    saveSettings();
    updateFavoriteButtonState();
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      const s = JSON.parse(raw);
      if (typeof s.baseBpm === 'number' && el.baseBpm) el.baseBpm.textContent = Number(s.baseBpm).toFixed(1);
      if (typeof s.startBpm === 'number') el.startBpm.value = String(s.startBpm);
      if (typeof s.targetBpm === 'number') el.targetBpm.value = String(s.targetBpm);
      if (typeof s.bpmStep === 'number') el.bpmStep.value = String(s.bpmStep);
      if (typeof s.measuresPerStep === 'number') el.measuresPerStep.value = String(s.measuresPerStep);
      if (typeof s.beatsPerMeasure === 'number') el.beatsPerMeasure.value = String(s.beatsPerMeasure);
      if (typeof s.volume === 'number') {
        el.volume.value = String(s.volume);
        if (el.volumeValue) el.volumeValue.textContent = Number(s.volume).toFixed(1);
      }
      if (typeof s.subdivisionsPerBeat === 'number' && el.subdivisions) {
        el.subdivisions.value = String(s.subdivisionsPerBeat);
        state.subdivisionsPerBeat = s.subdivisionsPerBeat; // stateも直接更新
      }
      // subdivisionボリュームの読み込み
      if (Array.isArray(s.subdivisionVolumes)) {
        state.subdivisionVolumes = s.subdivisionVolumes.slice(0, 8); // 最大8個まで
        // subdivisionsPerBeatに合わせて配列の長さを調整
        if (typeof s.subdivisionsPerBeat === 'number') {
          const currentCount = state.subdivisionVolumes.length;
          const targetCount = s.subdivisionsPerBeat;
          if (currentCount < targetCount) {
            // 足りない分を追加
            for (let i = currentCount; i < targetCount; i++) {
              state.subdivisionVolumes.push(i === 0 ? 1.0 : 0.5);
            }
          } else if (currentCount > targetCount) {
            // 余分な分を削除
            state.subdivisionVolumes = state.subdivisionVolumes.slice(0, targetCount);
          }
        }
      }
      // 旧形式のボリューム設定からの移行
      if (!Array.isArray(s.subdivisionVolumes)) {
        if (typeof s.quarterNoteVolume === 'number' || typeof s.eighthNoteVolume === 'number' || typeof s.sixteenthNoteVolume === 'number') {
          // 旧形式から新しい形式に変換
          const defaultVolumes = [1.0, 0.75, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
          if (typeof s.quarterNoteVolume === 'number') defaultVolumes[0] = s.quarterNoteVolume;
          if (typeof s.eighthNoteVolume === 'number') {
            const midPoint = Math.floor((s.subdivisionsPerBeat || 4) / 2);
            if (midPoint > 0 && midPoint < 8) defaultVolumes[midPoint] = s.eighthNoteVolume;
          }
          if (typeof s.sixteenthNoteVolume === 'number') {
            for (let i = 1; i < 8; i++) {
              if (i !== Math.floor((s.subdivisionsPerBeat || 4) / 2)) {
                defaultVolumes[i] = s.sixteenthNoteVolume;
              }
            }
          }
          state.subdivisionVolumes = defaultVolumes.slice(0, s.subdivisionsPerBeat || 4);
        }
      }
      if (typeof s.accentVolume === 'number' && el.accentVolume) {
        el.accentVolume.value = String(s.accentVolume);
        if (el.accentVolumeValue) el.accentVolumeValue.textContent = Number(s.accentVolume).toFixed(2);
      }
      if (typeof s.loop === 'boolean' && el.loop) {
        el.loop.setAttribute('aria-pressed', String(s.loop));
        const icon = el.loop.querySelector('.material-icons');
        if (icon) icon.textContent = 'repeat';
      }
      if (typeof s.bpmLocked === 'boolean' && el.bpmLock) {
        el.bpmLock.setAttribute('aria-pressed', String(s.bpmLocked));
        const icon = el.bpmLock.querySelector('.material-icons');
        if (icon) icon.textContent = s.bpmLocked ? 'lock' : 'lock_open';
      }
    } catch (_) {}
  }
  function saveSettings() {
    const s = collectInputs();
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(s));
    } catch (err) {
      console.error('Failed to save settings:', err);
      // 容量制限などのエラーは無視
    }
  }

  /** 入力値の読み込み */
  function collectInputs() {
    const baseBpm = clampNum(parseFloat(el.baseBpm?.textContent || '80'), BASE_BPM_MIN, BASE_BPM_MAX) || 80;
    const startBpm = el.startBpm ? clampNum(parseFloat(el.startBpm.value), PCT_MIN, PCT_MAX) || 100 : 100; // percent
    const targetBpm = el.targetBpm ? clampNum(parseFloat(el.targetBpm.value), PCT_MIN, PCT_MAX) || 140 : 140; // percent
    const bpmStep = el.bpmStep ? clampNum(parseFloat(el.bpmStep.value), 1, 100) || 5 : 5; // percent step
    const measuresPerStep = el.measuresPerStep ? clampInt(parseInt(el.measuresPerStep.value, 10), 1, 64) || 4 : 4;
    const beatsPerMeasure = el.beatsPerMeasure ? clampInt(parseInt(el.beatsPerMeasure.value, 10), 1, 8) || 4 : 4;
    const subdivisionsPerBeat = el.subdivisions ? clampInt(parseInt(el.subdivisions.value || '4', 10), 1, 8) || 4 : 4;
    // subdivisionボリュームを読み込み
    const subdivisionVolumes = [];
    for (let i = 0; i < subdivisionsPerBeat; i++) {
      const input = document.getElementById(`subdivisionVolume${i}`);
      if (input) {
        subdivisionVolumes.push(clampNum(parseFloat(input.value), 0, 1));
      } else {
        // 既存の値がない場合はデフォルト値を使用
        subdivisionVolumes.push(i === 0 ? 1.0 : 0.5);
      }
    }
    const accentVolume = el.accentVolume ? clampNum(parseFloat(el.accentVolume.value || '1'), 0, 1) : 1;
    const volume = el.volume ? clampNum(parseFloat(el.volume.value), 0, 8) : 4;
    const loop = el.loop?.getAttribute('aria-pressed') === 'true';
    const bpmLocked = el.bpmLock?.getAttribute('aria-pressed') === 'true';
    return { baseBpm, startBpm, targetBpm, bpmStep, measuresPerStep, beatsPerMeasure, subdivisionsPerBeat, subdivisionVolumes, accentVolume, volume, loop, bpmLocked };
  }

  function applyInputsToState() {
    const s = collectInputs();
    state.baseBpm = s.baseBpm;
    state.startBpm = s.startBpm; // percent
    state.targetBpm = s.targetBpm; // percent
    state.bpmStep = s.bpmStep;
    state.measuresPerStep = s.measuresPerStep;
    state.beatsPerMeasure = s.beatsPerMeasure;
    // subdivisionボリュームを更新（配列の長さを調整）
    const newVolumes = [];
    for (let i = 0; i < s.subdivisionsPerBeat; i++) {
      newVolumes.push(s.subdivisionVolumes[i] ?? (i === 0 ? 1.0 : 0.5));
    }
    state.subdivisionVolumes = newVolumes;
    state.accentVolume = s.accentVolume;
    state.volume = s.volume;
    state.loop = s.loop;
    state.bpmLocked = s.bpmLocked;
    // 設定変更時（カード選択時や手動変更時）は、BPMロック状態に関係なくBPMを反映
    // BPMロックは再生中の自動上昇を防ぐだけで、手動変更やカード選択時の反映は行われる
    // ただし、BPMロック時で停止中（再開時）は、現在のBPMを維持する
    // start()関数でBPMロック時の処理を行うため、ここでは常に開始BPMにリセット
    // （start()関数でBPMロック時は上書きされない）
    state.currentBpm = state.baseBpm * (state.startBpm / 100);
    updateUi();
    updateUiProgress(); // 小節番号の要素を再生成
    renderRingSegments();
    renderSubdivisionVolumes(); // subdivisionボリュームスライダーを再生成
    updateBpmRangeThumbs(); // 合計時間も更新される
  }

  /** subdivisionボリュームスライダーの生成・更新 */
  function renderSubdivisionVolumes() {
    if (!el.subdivisionVolumesContainer) return;
    const count = state.subdivisionsPerBeat;
    
    // 既存のスライダーをクリア
    el.subdivisionVolumesContainer.innerHTML = '';
    
    // 各subdivisionのボリュームスライダーを生成
    for (let i = 0; i < count; i++) {
      const field = document.createElement('div');
      field.className = 'field';
      
      const label = document.createElement('label');
      const labelText = i === 0 ? '拍頭' : `${i + 1}番目`;
      const tooltipText = i === 0 
        ? '拍の頭（1拍目の最初）のボリュームを調整します。'
        : `${i + 1}番目のタイミングのボリュームを調整します。パターンに応じて各タイミングの音量を個別に設定できます。`;
      label.setAttribute('for', `subdivisionVolume${i}`);
      label.setAttribute('title', tooltipText);
      label.textContent = labelText;
      
      const sliderContainer = document.createElement('div');
      sliderContainer.style.display = 'flex';
      sliderContainer.style.alignItems = 'center';
      sliderContainer.style.gap = '8px';
      
      const input = document.createElement('input');
      input.id = `subdivisionVolume${i}`;
      input.name = `subdivisionVolume${i}`;
      input.type = 'range';
      input.min = '0';
      input.max = '1';
      input.step = '0.01';
      input.value = String(state.subdivisionVolumes[i] ?? (i === 0 ? 1.0 : 0.5));
      
      const valueSpan = document.createElement('span');
      valueSpan.className = 'field__value';
      valueSpan.style.minWidth = '40px';
      valueSpan.style.textAlign = 'right';
      valueSpan.id = `subdivisionVolume${i}Value`;
      valueSpan.textContent = Number(input.value).toFixed(2);
      
      sliderContainer.appendChild(input);
      sliderContainer.appendChild(valueSpan);
      
      field.appendChild(label);
      field.appendChild(sliderContainer);
      
      // イベントリスナーを追加
      input.addEventListener('input', () => {
        const v = clampNum(parseFloat(input.value), 0, 1);
        valueSpan.textContent = Number(v).toFixed(2);
        state.subdivisionVolumes[i] = v;
        saveSettings();
      });
      
      el.subdivisionVolumesContainer.appendChild(field);
    }
  }

  function clampNum(v, min, max) {
    if (Number.isNaN(v)) return min;
    return Math.min(max, Math.max(min, v));
  }
  function clampInt(v, min, max) {
    if (!Number.isInteger(v)) return min;
    return Math.min(max, Math.max(min, v));
  }


  /** Audio 初期化 */
  function ensureAudio() {
    if (state.ctx) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const master = ctx.createGain();
      master.gain.value = state.volume;
      // 出力にリミッター + メイクアップゲイン
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-14, ctx.currentTime);
      comp.knee.setValueAtTime(24, ctx.currentTime);
      comp.ratio.setValueAtTime(16, ctx.currentTime);
      comp.attack.setValueAtTime(0.0015, ctx.currentTime);
      comp.release.setValueAtTime(0.18, ctx.currentTime);
      const makeup = ctx.createGain();
      makeup.gain.setValueAtTime(1.0, ctx.currentTime);
      master.connect(comp).connect(makeup).connect(ctx.destination);
      state.ctx = ctx;
      state.masterGain = master;
      state.limiter = comp;
      state.makeupGain = makeup;
    } catch (err) {
      console.error('AudioContext initialization failed:', err);
      alert('オーディオ機能の初期化に失敗しました。ブラウザがWeb Audio APIをサポートしていない可能性があります。');
    }
  }

  /** クリック音の生成（アタック短めのビープ） */
  function scheduleClick(time, isBeatHead, subdivision, subdivisionsPerBeat, isMeasureHead) {
    const ctx = state.ctx;
    if (!ctx) return;
    
    // 通常のクリック音（すべてのタイミングで鳴る）
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(2100, time);
    
    // subdivisionボリュームを使用（アクセントは適用しない）
    const volumeMultiplier = state.subdivisionVolumes[subdivision] ?? (subdivision === 0 ? 1.0 : 0.5);
    const base = isBeatHead ? 0.11 : 0.07;
    
    gain.gain.setValueAtTime(base * volumeMultiplier, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.035);
    // ハイパスでアタックを強調
    const hp = state.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1500, time);
    osc.connect(gain).connect(hp).connect(state.masterGain);
    osc.start(time);
    osc.stop(time + 0.05);

    // ノイズバーストを重ねて可聴感を上げる
    scheduleNoiseBurst(time, isBeatHead, subdivision, subdivisionsPerBeat, false); // アクセントは適用しない

    // 小節の頭の場合、追加でアクセント音を鳴らす
    if (isMeasureHead) {
      scheduleAccentClick(time);
    }
  }

  /** アクセント音の生成（小節の頭でのみ） */
  function scheduleAccentClick(time) {
    const ctx = state.ctx;
    if (!ctx) return;
    
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    // アクセントは少し高めの周波数
    osc.type = 'square';
    osc.frequency.setValueAtTime(2800, time);
    
    // アクセントボリュームを適用
    const accentGain = 0.15 * state.accentVolume;
    gain.gain.setValueAtTime(accentGain, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.04);
    
    // ハイパスでアタックを強調
    const hp = state.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1800, time);
    osc.connect(gain).connect(hp).connect(state.masterGain);
    osc.start(time);
    osc.stop(time + 0.05);

    // アクセント用のノイズバースト
    scheduleAccentNoiseBurst(time);
  }

  /** アクセント用ノイズバースト */
  function scheduleAccentNoiseBurst(time) {
    const ctx = state.ctx;
    if (!ctx) return;
    const dur = 0.035;
    const frameCount = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, frameCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frameCount; i++) {
      data[i] = (Math.random() * 2 - 1);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(3000, time);
    bp.Q.setValueAtTime(1.5, time);
    const g = ctx.createGain();
    const accentGain = 0.12 * state.accentVolume;
    g.gain.setValueAtTime(accentGain, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    src.connect(bp).connect(g).connect(state.masterGain);
    src.start(time);
    src.stop(time + dur);
  }

  function scheduleNoiseBurst(time, isBeatHead, subdivision, subdivisionsPerBeat) {
    const ctx = state.ctx;
    if (!ctx) return;
    const dur = 0.03;
    const frameCount = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, frameCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frameCount; i++) {
      // ホワイトノイズ
      data[i] = (Math.random() * 2 - 1);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2500, time);
    bp.Q.setValueAtTime(1.2, time);
    const g = ctx.createGain();
    
    // subdivisionボリュームを使用（アクセントは適用しない）
    const volumeMultiplier = state.subdivisionVolumes[subdivision] ?? (subdivision === 0 ? 1.0 : 0.5);
    const baseGain = isBeatHead ? 0.1 : 0.065;
    
    g.gain.setValueAtTime(baseGain * volumeMultiplier, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    src.connect(bp).connect(g).connect(state.masterGain);
    src.start(time);
    src.stop(time + dur);
  }

  function secondsPerBeat(bpm) {
    return 60.0 / bpm;
  }

  /** スケジューラ本体 */
  function schedulerTick() {
    const ctx = state.ctx;
    if (!ctx) return;
    // 先読み時間内に入るまで次の音を予約
    while (state.nextNoteTime < ctx.currentTime + scheduleAheadTimeSec) {
      const isBeatHead = state.currentSubdivision === 0;
      // 拍頭で保留中のBPMを反映（次小節へ入る瞬間に更新）
      if (isBeatHead && state.currentBeatInMeasure === 0 && state.pendingBpm != null) {
        state.currentBpm = state.pendingBpm;
        state.pendingBpm = null;
      }
      // 表示用の小節:拍は「今から鳴る拍」を採用
      state.displayBeat = state.currentBeatInMeasure + 1;
      state.displayMeasure = state.currentMeasureCount + 1;
      // 小節の頭で進行表示も更新
      if (isBeatHead && state.currentBeatInMeasure === 0) {
        state.displayProgress = state.currentMeasureCount + 1;
      }
      // 拍の頭でビジュアル更新（円周セグメントを光らせる）
      if (isBeatHead) {
        requestAnimationFrame(() => {
          updateVisual();
        });
      }
      scheduleClick(state.nextNoteTime, isBeatHead, state.currentSubdivision, state.subdivisionsPerBeat, isBeatHead && state.currentBeatInMeasure === 0);

      advanceNote();
    }
  }

  function advanceNote() {
    // 次のサブディビジョンへ
    const spb = secondsPerBeat(state.currentBpm);
    const subDur = spb / Math.max(1, state.subdivisionsPerBeat);
    state.nextNoteTime += subDur;

    state.currentSubdivision += 1;
    if (state.currentSubdivision >= Math.max(1, state.subdivisionsPerBeat)) {
      state.currentSubdivision = 0;
      state.currentBeatInMeasure += 1;
      if (state.currentBeatInMeasure >= state.beatsPerMeasure) {
        state.currentBeatInMeasure = 0;
        state.currentMeasureCount += 1;
        handleMeasureBoundary();
      }
    }
  }

  /** 小節境界でBPM上昇などを管理 */
  function handleMeasureBoundary() {
    if (state.measuresPerStep <= 0) return;
    if (state.currentMeasureCount < state.measuresPerStep) return;

    state.currentMeasureCount = 0;

    // BPM固定時はBPM変更をスキップ
    if (state.bpmLocked) return;

    // 方向性を自動判断（開始 < 目標 → 上昇、開始 > 目標 → 下降も対応）
    // パーセントで増減し、実BPMは baseBpm * (percent/100)
    const increasing = state.startBpm <= state.targetBpm;
    const stepPct = increasing ? state.bpmStep : -state.bpmStep;
    const currentPct = Math.round((state.currentBpm / state.baseBpm) * 100);
    let nextPct = currentPct + stepPct;

    // 目標値を超える場合は目標値に制限
    if (increasing) {
      if (nextPct > state.targetBpm) {
        nextPct = state.targetBpm;
      }
    } else {
      if (nextPct < state.targetBpm) {
        nextPct = state.targetBpm;
      }
    }

    // 現在のBPMが既に目標値の場合、ループ処理
    if (currentPct === state.targetBpm) {
      if (state.loop) {
        state.pendingBpm = state.baseBpm * (state.startBpm / 100); // 次小節の頭で反映
      } else {
        state.pendingBpm = state.baseBpm * (state.targetBpm / 100); // 次小節の頭で反映
      }
    } else if (nextPct === state.targetBpm) {
      // 目標値に到達した場合は目標値を設定（ループ処理は次のサイクルで）
      state.pendingBpm = state.baseBpm * (state.targetBpm / 100);
    } else {
      state.pendingBpm = state.baseBpm * (nextPct / 100);
    }
  }

  /** 再生開始 */
  async function start() {
    if (state.isPlaying) return;
    ensureAudio();
    if (state.ctx.state === 'suspended') {
      try { await state.ctx.resume(); } catch (_) {}
    }

    // Save preset before starting
    saveCurrentAsPreset();

    // BPMロック時は現在のBPMを保存（applyInputsToState()でリセットされる前に）
    const savedBpm = state.bpmLocked ? state.currentBpm : null;

    applyInputsToState();
    state.masterGain.gain.value = state.volume;

    state.isPlaying = true;
    el.startStopBtn.textContent = '⏸';
    el.startStopBtn.setAttribute('aria-pressed', 'true');
    if (el.metronomePanel) el.metronomePanel.setAttribute('data-playing', 'true');
    toggleInputsDisabled(true);
    if (el.bpmRange) el.bpmRange.setAttribute('aria-disabled', 'true');

    // BPMロック時は保存したBPMを復元、ロック解除時は開始BPMから開始
    if (state.bpmLocked && savedBpm != null) {
      state.currentBpm = savedBpm;
    } else if (!state.bpmLocked) {
      state.currentBpm = state.baseBpm * (state.startBpm / 100);
    }
    
    state.currentBeatInMeasure = 0;
    state.currentSubdivision = 0;
    state.currentMeasureCount = 0;
    state.displayBeat = 1;
    state.displayMeasure = 1;
    state.displayProgress = 1;
    state.pendingBpm = null;
    state.nextNoteTime = state.ctx.currentTime + 0.05; // 少し余裕を持って開始
    // リングセグメントを生成
    renderRingSegments();
    
    // 小節数の枠を光らせる
    if (el.progress) {
      const bar = el.progress.querySelector('.progress-bar');
      if (bar) {
        bar.textContent = '1';
        bar.classList.remove('progress-bar--glow');
        void bar.offsetWidth; // リフローを強制
        bar.classList.add('progress-bar--glow');
      }
    }
    
    // タイマー駆動のスケジューラ
    state.timerId = window.setInterval(schedulerTick, lookaheadMs);
    // 画面更新
    const loop = () => {
      updateUi();
      state.rafId = requestAnimationFrame(loop);
    };
    state.rafId = requestAnimationFrame(loop);
    // 最初の拍を光らせる
    requestAnimationFrame(() => {
      updateVisual();
    });
  }

  /** 停止 */
  function stop() {
    if (!state.isPlaying) return;
    state.isPlaying = false;
    el.startStopBtn.textContent = '▶';
    el.startStopBtn.setAttribute('aria-pressed', 'false');
    if (el.metronomePanel) el.metronomePanel.setAttribute('data-playing', 'false');
    toggleInputsDisabled(false);
    if (el.bpmRange) el.bpmRange.setAttribute('aria-disabled', 'false');
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    // 全ての円周セグメントをリセット
    if (el.vizRing) {
      const arcs = el.vizRing.querySelectorAll('.viz__arc');
      arcs.forEach((a) => a.classList.remove('viz__arc--flash'));
    }
    // 進行表示をリセット（全て暗くする）
    updateUiProgress();
    // BPMロックされていない場合、即座に開始テンポに戻す
    if (!state.bpmLocked) {
      state.currentBpm = state.baseBpm * (state.startBpm / 100);
      state.currentMeasureCount = 0;
      updateUi();
      updateBpmRangeThumbs();
    }
  }
  function toggleInputsDisabled(disabled) {
    const lock = [el.startBpm, el.targetBpm, el.bpmStep, el.measuresPerStep, el.beatsPerMeasure, el.subdivisions];
    lock.forEach((n) => { if (n) n.disabled = !!disabled; });
    // 音量とループは再生中も変更可
  }


  /** UI 更新 */
  function updateUi() {
    const bpmText = Number(state.currentBpm).toFixed(1);
    // リング中心にBPMと相対テンポを表示
    if (el.vizCenterBpm) {
      el.vizCenterBpm.textContent = bpmText;
    }
    if (el.vizCenterTempo) {
      const relativeTempo = (state.currentBpm / state.baseBpm) * 100;
      el.vizCenterTempo.textContent = Number(relativeTempo).toFixed(1) + '%';
    }
    updateUiProgress();
    // 現在BPMラベルの同期
    updateBpmRangeThumbs();
  }
  function updateUiProgress() {
    if (!el.progress) return;
    
    // 小節数の枠が存在しない場合は1つだけ作成
    if (el.progress.children.length === 0) {
      const bar = document.createElement('div');
      bar.className = 'progress-bar';
      el.progress.appendChild(bar);
    }
    
    // 現在の小節数を表示
    const bar = el.progress.querySelector('.progress-bar');
    if (bar) {
      const previousMeasure = parseInt(bar.textContent) || 0;
      const currentMeasure = state.displayMeasure;
      bar.textContent = String(currentMeasure);
      
      // 小節が切り替わった場合、光るアニメーションを追加
      if (previousMeasure !== currentMeasure && previousMeasure > 0) {
        bar.classList.remove('progress-bar--glow');
        // クラスを一度削除してから再追加することでアニメーションを再実行
        void bar.offsetWidth; // リフローを強制
        bar.classList.add('progress-bar--glow');
      }
    }
  }

  /** リングの円周セグメント（弧）の生成 */
  function renderRingSegments() {
    if (!el.vizRing) return;
    // 中心のBPM要素を保持
    const centerBpm = el.vizCenterBpm;
    // SVG要素を削除（既存のSVGがある場合）
    const existingSvg = el.vizRing.querySelector('svg');
    if (existingSvg) {
      existingSvg.remove();
    }
    
    const beats = state.beatsPerMeasure;
    const anglePerBeat = 360 / beats;
    const size = 200; // リングのサイズ（px）
    const center = size / 2;
    const radius = size / 2 - 2; // リングの境界線内側（border分を引く）
    
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    
    for (let i = 0; i < beats; i++) {
      const startAngle = (i * anglePerBeat - 90) * Math.PI / 180;
      const endAngle = ((i + 1) * anglePerBeat - 90) * Math.PI / 180;
      
      // SVGの円弧を描画（大円弧フラグ）
      const largeArcFlag = anglePerBeat > 180 ? 1 : 0;
      const startX = center + radius * Math.cos(startAngle);
      const startY = center + radius * Math.sin(startAngle);
      const endX = center + radius * Math.cos(endAngle);
      const endY = center + radius * Math.sin(endAngle);
      
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'viz__arc');
      path.setAttribute('data-beat-index', String(i));
      path.setAttribute('d', `M ${startX} ${startY} A ${radius} ${radius} 0 ${largeArcFlag} 1 ${endX} ${endY}`);
      
      svg.appendChild(path);
    }
    
    el.vizRing.appendChild(svg);
  }

  /** 視覚リング更新（拍のタイミングで円周セグメントを光らせる） */
  function updateVisual() {
    if (!el.vizRing || !state.isPlaying) return;
    const arcs = el.vizRing.querySelectorAll('.viz__arc');
    if (arcs.length === 0) return;
    // displayBeat（1始まり）を0始まりのインデックスに変換
    const currentBeatIndex = state.displayBeat - 1;
    arcs.forEach((arc, idx) => {
      if (idx === currentBeatIndex) {
        // アニメーションを再実行するために一度クラスを削除してから追加
        const wasActive = arc.classList.contains('viz__arc--flash');
        arc.classList.remove('viz__arc--flash');
        // アニメーションを再実行するため、一度removeしてから追加
        // 既にクラスがなかった場合は即座に追加（最初の拍の場合）
        if (!wasActive) {
          arc.classList.add('viz__arc--flash');
        } else {
          requestAnimationFrame(() => {
            arc.classList.add('viz__arc--flash');
          });
        }
      }
    });
  }

  /** イベントバインド */
  function bindEvents() {
    if (el.startStopBtn) {
      el.startStopBtn.addEventListener('click', () => {
        if (state.isPlaying) stop(); else start();
      });
    }
    // キーボード操作: Spaceで開始/停止
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
      if (e.code === 'Space') { 
        e.preventDefault(); 
        state.isPlaying ? stop() : start(); 
      }
      // LキーでBPM固定のトグル
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        if (el.bpmLock) {
          el.bpmLock.click();
        }
      }
      // Rキーでリピートのトグル
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        if (el.loop) {
          el.loop.click();
        }
      }
    });

    // 入力変更で即時保存（再生中のパラメータは小節境界で適用される箇所もある）
    const inputs = [
      el.startBpm, el.targetBpm, el.bpmStep,
      el.measuresPerStep, el.beatsPerMeasure, el.subdivisions, el.volume,
      el.accentVolume,
    ].filter(Boolean); // null/undefinedを除外
    
    inputs.forEach((node) => {
      if (!node) return;
      
      node.addEventListener('change', () => {
        saveSettings();
        updateFavoriteButtonState();
        // 音量は即時反映
        if (node === el.volume) {
          const v = clampNum(parseFloat(el.volume.value), 0, 8);
          state.volume = v;
          if (state.masterGain) state.masterGain.gain.value = v;
          // 音量表示を更新
          if (el.volumeValue) {
            el.volumeValue.textContent = Number(v).toFixed(1);
          }
        } else if (node === el.subdivisions) {
          state.subdivisionsPerBeat = clampInt(parseInt(el.subdivisions.value, 10), 1, 8) || 4;
          applyInputsToState(); // subdivisionボリュームスライダーを再生成
        }
        if (node === el.beatsPerMeasure) {
          // 拍子が変わったらリングを再生成
          state.beatsPerMeasure = clampInt(parseInt(el.beatsPerMeasure.value, 10), 1, 8) || 4;
          renderRingSegments();
        }
        if (node === el.measuresPerStep) {
          // 小節数が変わったら進行表示を更新
          state.measuresPerStep = clampInt(parseInt(el.measuresPerStep.value, 10), 1, 64) || 4;
          updateUiProgress();
        }
        if (node === el.startBpm || node === el.targetBpm) {
          // 値の整合（開始<=目標）とスライダー反映
          normalizeStartTarget();
          updateBpmRangeThumbs();
        }
        if (node === el.startBpm || node === el.targetBpm || node === el.bpmStep || node === el.measuresPerStep || node === el.beatsPerMeasure) {
          // 合計時間を更新
          updateTotalTime();
        }
      });
      // number 入力の連打用
      if (node.tagName === 'INPUT' && node.type === 'number') {
        node.addEventListener('input', () => {
          saveSettings();
          updateFavoriteButtonState();
        });
      }
      // 音量スライダーのinputイベントでも表示を更新
      if (node === el.volume) {
        node.addEventListener('input', () => {
          const v = clampNum(parseFloat(el.volume.value), 0, 8);
          if (el.volumeValue) {
            el.volumeValue.textContent = Number(v).toFixed(1);
          }
          updateFavoriteButtonState();
        });
      }
      // アクセントのボリュームスライダーのinputイベント
      if (node === el.accentVolume) {
        node.addEventListener('input', () => {
          const v = clampNum(parseFloat(el.accentVolume.value), 0, 1);
          if (el.accentVolumeValue) {
            el.accentVolumeValue.textContent = Number(v).toFixed(2);
          }
          state.accentVolume = v;
          saveSettings();
        });
      }
    });

    // BPM固定ボタンのトグル
    if (el.bpmLock) {
      el.bpmLock.addEventListener('click', () => {
        const current = el.bpmLock.getAttribute('aria-pressed') === 'true';
        const next = !current;
        el.bpmLock.setAttribute('aria-pressed', String(next));
        const icon = el.bpmLock.querySelector('.material-icons');
        if (icon) icon.textContent = next ? 'lock' : 'lock_open';
        state.bpmLocked = next;
        saveSettings();
      });
    }

    // リピートボタンのトグル
    if (el.loop) {
      el.loop.addEventListener('click', () => {
        const current = el.loop.getAttribute('aria-pressed') === 'true';
        const next = !current;
        el.loop.setAttribute('aria-pressed', String(next));
        const icon = el.loop.querySelector('.material-icons');
        if (icon) icon.textContent = 'repeat';
        state.loop = next;
        saveSettings();
        updateFavoriteButtonState();
      });
    }

    // BPMレンジ（数直線）ハンドラ
    if (el.bpmRange && el.thumbStart && el.thumbTarget) {
      const onPointer = (thumb, e) => {
        e.preventDefault();
        thumb.setPointerCapture?.(e.pointerId);
        const rect = el.bpmRange.getBoundingClientRect();
        const move = (ev) => {
          const x = Math.min(rect.right, Math.max(rect.left, ev.clientX));
          const ratio = (x - rect.left) / rect.width;
          const pct = Math.round(PCT_MIN + ratio * (PCT_MAX - PCT_MIN));
          if (thumb === el.thumbStart) {
            el.startBpm.value = String(pct);
          } else {
            el.targetBpm.value = String(pct);
          }
          normalizeStartTarget();
          applyInputsToState();
          saveSettings();
        };
        const up = (ev) => {
          thumb.releasePointerCapture?.(e.pointerId);
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up, { once: true });
      };
      [el.thumbStart, el.thumbTarget].forEach((th) => {
        th.addEventListener('pointerdown', (e) => {
          if (state.isPlaying) return; // 再生中は無効
          onPointer(th, e);
        });
      });
      // トラッククリックで近い方を移動
      el.bpmRange.addEventListener('pointerdown', (e) => {
        if (state.isPlaying) return;
        const rect = el.bpmRange.getBoundingClientRect();
        const x = Math.min(rect.right, Math.max(rect.left, e.clientX));
        const ratio = (x - rect.left) / rect.width;
        const pct = Math.round(PCT_MIN + ratio * (PCT_MAX - PCT_MIN));
        const start = parseFloat(el.startBpm.value);
        const target = parseFloat(el.targetBpm.value);
        const toStart = Math.abs(pct - start) <= Math.abs(pct - target);
        (toStart ? el.startBpm : el.targetBpm).value = String(pct);
        normalizeStartTarget();
        applyInputsToState();
        saveSettings();
      });
    }

    // 基準BPM調整ボタン
    const adjustBase = (delta) => {
      const current = clampNum(parseFloat(el.baseBpm.textContent || '80'), BASE_BPM_MIN, BASE_BPM_MAX);
      const next = clampNum((current + delta), BASE_BPM_MIN, BASE_BPM_MAX);
      el.baseBpm.textContent = next.toFixed(1);
      applyInputsToState();
      saveSettings();
      updateFavoriteButtonState();
    };
    if (el.baseBpmMinus5) el.baseBpmMinus5.addEventListener('click', () => adjustBase(-5));
    if (el.baseBpmMinus1) el.baseBpmMinus1.addEventListener('click', () => adjustBase(-1));
    if (el.baseBpmPlus1) el.baseBpmPlus1.addEventListener('click', () => adjustBase(1));
    if (el.baseBpmPlus5) el.baseBpmPlus5.addEventListener('click', () => adjustBase(5));

    // 矢印キーで基本テンポを変更
    document.addEventListener('keydown', (e) => {
      // 入力フィールドにフォーカスがある場合は無視
      const activeElement = document.activeElement;
      if (activeElement && (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA' || activeElement.tagName === 'SELECT')) {
        return;
      }
      
      // 左右矢印キーで基本テンポを変更
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        adjustBase(e.shiftKey ? -5 : -1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        adjustBase(e.shiftKey ? 5 : 1);
      }
    });

    if (el.presetsList) {
      el.presetsList.addEventListener('click', (e) => {
        const t = e.target;
        if (!(t instanceof HTMLElement)) return;
        // 削除ボタンは除外
        if (t.closest('.presets__item-delete')) return;
        const item = t.closest('.presets__item');
        if (!item) return;
        const btn = item.querySelector('.presets__item-button');
        if (!btn) return;
        const idx = parseInt(item.getAttribute('data-index') || '-1', 10);
        if (idx >= 0 && idx < state.presets.length) {
          applyPreset(state.presets[idx]);
          // 同一があれば先頭に
          const snap = settingsSnapshot();
          const found = state.presets.findIndex(pr => presetEquals(pr, snap));
          if (found >= 0) {
            const [exist] = state.presets.splice(found, 1);
            state.presets.unshift(exist);
            savePresets();
            renderPresets();
          }
        }
      });
    }
    if (el.addFavoriteBtn) {
      el.addFavoriteBtn.addEventListener('click', () => {
        toggleFavorite();
      });
    }
    // タブ切り替え
    if (el.tabFavorites && el.tabPresets) {
      el.tabFavorites.addEventListener('click', () => {
        switchTab('favorites');
      });
      el.tabPresets.addEventListener('click', () => {
        switchTab('presets');
      });
    }
  }
  function switchTab(tabName) {
    if (tabName === 'favorites') {
      if (el.tabFavorites) {
        el.tabFavorites.classList.add('tabs__button--active');
        el.tabFavorites.setAttribute('aria-selected', 'true');
      }
      if (el.tabPresets) {
        el.tabPresets.classList.remove('tabs__button--active');
        el.tabPresets.setAttribute('aria-selected', 'false');
      }
      if (el.tabPanelFavorites) {
        el.tabPanelFavorites.classList.add('tabs__panel--active');
      }
      if (el.tabPanelPresets) {
        el.tabPanelPresets.classList.remove('tabs__panel--active');
      }
    } else if (tabName === 'presets') {
      if (el.tabFavorites) {
        el.tabFavorites.classList.remove('tabs__button--active');
        el.tabFavorites.setAttribute('aria-selected', 'false');
      }
      if (el.tabPresets) {
        el.tabPresets.classList.add('tabs__button--active');
        el.tabPresets.setAttribute('aria-selected', 'true');
      }
      if (el.tabPanelFavorites) {
        el.tabPanelFavorites.classList.remove('tabs__panel--active');
      }
      if (el.tabPanelPresets) {
        el.tabPanelPresets.classList.add('tabs__panel--active');
      }
    }
  }

  function normalizeStartTarget() {
    let s = clampNum(parseFloat(el.startBpm.value), PCT_MIN, PCT_MAX);
    let t = clampNum(parseFloat(el.targetBpm.value), PCT_MIN, PCT_MAX);
    if (s > t) { const tmp = s; s = t; t = tmp; }
    el.startBpm.value = String(Math.round(s));
    el.targetBpm.value = String(Math.round(t));
  }

  /** 合計時間を計算して表示 */
  function updateTotalTime() {
    if (!el.totalTimeDisplay) return;
    
    const baseBpm = clampNum(parseFloat(el.baseBpm?.textContent || '80'), BASE_BPM_MIN, BASE_BPM_MAX) || 80;
    const startBpm = clampNum(parseFloat(el.startBpm.value), PCT_MIN, PCT_MAX) || 100;
    const targetBpm = clampNum(parseFloat(el.targetBpm.value), PCT_MIN, PCT_MAX) || 140;
    const bpmStep = clampNum(parseFloat(el.bpmStep.value), 1, 100) || 5;
    const measuresPerStep = clampInt(parseInt(el.measuresPerStep.value, 10), 1, 64) || 4;
    const beatsPerMeasure = clampInt(parseInt(el.beatsPerMeasure.value, 10), 1, 8) || 4;
    
    // 開始BPMと目標BPMが同じ場合は0秒
    if (startBpm === targetBpm) {
      el.totalTimeDisplay.textContent = '合計時間: 0秒';
      return;
    }
    
    // ステップ数を計算
    const bpmDiff = Math.abs(targetBpm - startBpm);
    const stepCount = Math.ceil(bpmDiff / bpmStep);
    
    // 各ステップの時間を計算
    let totalSeconds = 0;
    const increasing = startBpm <= targetBpm;
    
    for (let i = 0; i < stepCount; i++) {
      // 現在のステップのBPM（%）を計算
      const currentStepPct = increasing 
        ? Math.min(startBpm + (i * bpmStep), targetBpm)
        : Math.max(startBpm - (i * bpmStep), targetBpm);
      
      // 実際のBPMを計算
      const currentBpm = baseBpm * (currentStepPct / 100);
      
      // 1小節の時間（秒）= (60 / BPM) * beatsPerMeasure
      const secondsPerMeasure = (60 / currentBpm) * beatsPerMeasure;
      
      // このステップでの合計時間 = 1小節の時間 * measuresPerStep
      totalSeconds += secondsPerMeasure * measuresPerStep;
    }
    
    // 表示形式に変換（分:秒）
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = Math.floor(totalSeconds % 60);
    
    if (minutes > 0) {
      el.totalTimeDisplay.textContent = `合計時間: ${minutes}分${seconds}秒`;
    } else {
      el.totalTimeDisplay.textContent = `合計時間: ${seconds}秒`;
    }
  }

  function updateBpmRangeThumbs() {
    if (!el.bpmRange || !el.thumbStart || !el.thumbTarget || !el.bpmRangeFill) return;
    const s = clampNum(parseFloat(el.startBpm.value), PCT_MIN, PCT_MAX);
    const t = clampNum(parseFloat(el.targetBpm.value), PCT_MIN, PCT_MAX);
    const cBpm = clampNum(state.currentBpm, BASE_BPM_MIN * (PCT_MIN/100), BASE_BPM_MAX * (PCT_MAX/100));
    const sRatio = (s - PCT_MIN) / (PCT_MAX - PCT_MIN);
    const tRatio = (t - PCT_MIN) / (PCT_MAX - PCT_MIN);
    const cRatio = ((cBpm / state.baseBpm) * 100 - PCT_MIN) / (PCT_MAX - PCT_MIN);
    const left = Math.min(sRatio, tRatio) * 100;
    const right = Math.max(sRatio, tRatio) * 100;
    el.thumbStart.style.left = `${sRatio * 100}%`;
    el.thumbTarget.style.left = `${tRatio * 100}%`;
    el.bpmRangeFill.style.left = `${left}%`;
    el.bpmRangeFill.style.right = `${100 - right}%`;
    if (el.bpmLabelStart && el.bpmLabelTarget) {
      el.bpmLabelStart.style.left = `${sRatio * 100}%`;
      el.bpmLabelTarget.style.left = `${tRatio * 100}%`;
      el.bpmLabelStart.textContent = `${Math.round(s)}%`;
      el.bpmLabelTarget.textContent = `${Math.round(t)}%`;
    }
    if (el.bpmLabelCurrent) {
      el.bpmLabelCurrent.style.left = `${cRatio * 100}%`;
      const currentPct = (state.currentBpm / state.baseBpm) * 100;
      el.bpmLabelCurrent.textContent = `${Number(currentPct).toFixed(1)}%`;
    }
    // 合計時間を更新
    updateTotalTime();
  }

  /** 初期化 */
  function init() {
    loadSettings();
    applyInputsToState();
    bindEvents();
    updateUi();
    renderRingSegments();
    renderSubdivisionVolumes(); // subdivisionボリュームスライダーを生成
    loadPresets();
    loadFavorites();
    updateFavoriteButtonState();
    // 初期状態の設定
    if (el.metronomePanel) el.metronomePanel.setAttribute('data-playing', 'false');
    // iOS対策: 初回ユーザー操作までAudioContext作成は遅延
  }

  init();
})();


