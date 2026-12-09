import debug from '../../services/debugger'
import configManager from '../../services/configManager'

import { EventEmitter } from 'node:events'

interface DirectionalParameterNames {
  Z_Positive_Param: string
  Z_Negative_Param: string
  X_Positive_Param: string
  X_Negative_Param: string
  Y_Positive_Param: string
  Y_Negative_Param: string
}

interface LeashConfig {
  RunDeadzone: number
  WalkDeadzone: number
  StrengthMultiplier: number
  UpDownCompensation: number
  UpDownDeadzone: number
  ActiveDelay: number
  InactiveDelay: number
  Logging: boolean
  PhysboneParameters: string[]
  DirectionalParameters: DirectionalParameterNames
}

interface OscMessageData {
  address: string
  value: number
}

interface OscService {
  isListening: boolean
  sendMessage(address: string, value: number, type: string): void
}

/**
 * Default configuration for OSCLeash
 */
const DefaultConfig = {
  RunDeadzone: 0.70,
  WalkDeadzone: 0.15,
  StrengthMultiplier: 1.2,
  UpDownCompensation: 1.0,
  UpDownDeadzone: 0.5,
  ActiveDelay: 20, // milliseconds
  InactiveDelay: 500, // milliseconds
  Logging: false,
  PhysboneParameters: ["Leash"],
  DirectionalParameters: {
    Z_Positive_Param: "Leash_Z+",
    Z_Negative_Param: "Leash_Z-",
    X_Positive_Param: "Leash_X+",
    X_Negative_Param: "Leash_X-",
    Y_Positive_Param: "Leash_Y+",
    Y_Negative_Param: "Leash_Y-"
  }
} satisfies LeashConfig

/**
 * Configuration Settings Manager
 */
class OSCLeashConfig {
  RunDeadzone!: number
  WalkDeadzone!: number
  StrengthMultiplier!: number
  UpDownCompensation!: number
  UpDownDeadzone!: number
  ActiveDelay!: number
  InactiveDelay!: number
  Logging!: boolean
  Leashes!: string[]
  DirectionalParameters!: DirectionalParameterNames
  constructor(configData: LeashConfig | null = null) {
    this.setSettings(configData || DefaultConfig)
  }

  setSettings(configJson: LeashConfig): void {
    try {
      this.RunDeadzone = configJson.RunDeadzone ?? DefaultConfig.RunDeadzone
      this.WalkDeadzone = configJson.WalkDeadzone ?? DefaultConfig.WalkDeadzone
      this.StrengthMultiplier = configJson.StrengthMultiplier ?? DefaultConfig.StrengthMultiplier
      this.UpDownCompensation = configJson.UpDownCompensation ?? DefaultConfig.UpDownCompensation
      this.UpDownDeadzone = configJson.UpDownDeadzone ?? DefaultConfig.UpDownDeadzone
      this.ActiveDelay = configJson.ActiveDelay ?? DefaultConfig.ActiveDelay
      this.InactiveDelay = configJson.InactiveDelay ?? DefaultConfig.InactiveDelay
      this.Logging = configJson.Logging ?? DefaultConfig.Logging
      this.Leashes = configJson.PhysboneParameters || DefaultConfig.PhysboneParameters
      this.DirectionalParameters = configJson.DirectionalParameters || DefaultConfig.DirectionalParameters
    } catch (error) {
      debug.logError(`OSCLeash: Malformed config, using defaults: ${(error as Error).message}`)
      this.setSettings(DefaultConfig)
    }
  }

  printInfo(): void {
    debug.info('OSCLeash Settings:')
    if (this.Logging) {
      debug.info('  Logging is enabled')
    }
    debug.info(`  Using OSC-Query for receiving, legacy OSC for sending`)
    debug.info(`  Leash name(s): ${this.Leashes.join(', ')}`)
    debug.info(`  Strength Multiplier: ${this.StrengthMultiplier}`)
    debug.info(`  Delays: ${this.ActiveDelay}ms & ${this.InactiveDelay}ms`)
    debug.info(`  Running Deadzone: ${(this.RunDeadzone * 100).toFixed(0)}% stretch`)
    debug.info(`  Walking Deadzone: ${(this.WalkDeadzone * 100).toFixed(0)}% stretch`)
    debug.info(`  Up/Down Compensation: ${this.UpDownCompensation} & ${(this.UpDownDeadzone * 100).toFixed(0)}% Max Angle`)
  }

  toJSON(): LeashConfig {
    return {
      RunDeadzone: this.RunDeadzone,
      WalkDeadzone: this.WalkDeadzone,
      StrengthMultiplier: this.StrengthMultiplier,
      UpDownCompensation: this.UpDownCompensation,
      UpDownDeadzone: this.UpDownDeadzone,
      ActiveDelay: this.ActiveDelay,
      InactiveDelay: this.InactiveDelay,
      Logging: this.Logging,
      PhysboneParameters: this.Leashes,
      DirectionalParameters: this.DirectionalParameters
    }
  }
}
/**
 * Leash Data Structure
 */
class Leash {
  Name: string
  settings: OSCLeashConfig
  Stretch: number
  Z_Positive: number
  Z_Negative: number
  X_Positive: number
  X_Negative: number
  Y_Positive: number
  Y_Negative: number
  Grabbed: boolean
  wasGrabbed: boolean
  Posed: boolean
  Active: boolean
  Z_Positive_ParamName: string
  Z_Negative_ParamName: string
  X_Positive_ParamName: string
  X_Negative_ParamName: string
  Y_Positive_ParamName: string
  Y_Negative_ParamName: string
  constructor(paraName: string, contacts: DirectionalParameterNames, settings: OSCLeashConfig) {
    this.Name = paraName
    this.settings = settings
    this.Stretch = 0
    this.Z_Positive = 0
    this.Z_Negative = 0
    this.X_Positive = 0
    this.X_Negative = 0
    this.Y_Positive = 0
    this.Y_Negative = 0
    // Booleans for thread logic - ALWAYS start in idle state
    this.Grabbed = false
    this.wasGrabbed = false
    this.Posed = false
    this.Active = false
    //debug.info(`Leash ${this.Name} initialized - Grabbed: ${this.Grabbed}, Active: ${this.Active}`)
    this.Z_Positive_ParamName = contacts.Z_Positive_Param
    this.Z_Negative_ParamName = contacts.Z_Negative_Param
    this.X_Positive_ParamName = contacts.X_Positive_Param
    this.X_Negative_ParamName = contacts.X_Negative_Param
    this.Y_Positive_ParamName = contacts.Y_Positive_Param
    this.Y_Negative_ParamName = contacts.Y_Negative_Param
  }
  resetMovement(): void {
    this.Z_Positive = 0
    this.Z_Negative = 0
    this.X_Positive = 0
    this.X_Negative = 0
    this.Y_Positive = 0
    this.Y_Negative = 0
  }
  printDirections(): void {
    const z = `Z: ${this.Z_Positive.toFixed(2)},${this.Z_Negative.toFixed(2)}`
    const x = `X: ${this.X_Positive.toFixed(2)},${this.X_Negative.toFixed(2)}`
    const y = `Y: ${this.Y_Positive.toFixed(2)},${this.Y_Negative.toFixed(2)}`
  }
}
/**
 * OSC Package Controller - Handles OSC message routing
 */
class OSCPackageController {
  leashes: Leash[]
  oscQuery: EventEmitter | null
  oscService: OscService | null
  addonInstance: OSCLeashAddon | null
  listeners: Map<string, (value: number) => void>
  dispatchHandler: ((oscData: OscMessageData) => void) | null
  onLeashActivate: ((leash: Leash) => void) | null
  onLeashDeactivate: ((leash: Leash) => void) | null
  constructor(leashCollection: Leash[], oscQuery: EventEmitter | null, oscService: OscService | null, addonInstance: OSCLeashAddon | null = null) {
    if (!leashCollection || leashCollection.length === 0) {
      throw new Error("Leash collection empty within Package manager.")
    }
    this.leashes = leashCollection
    this.oscQuery = oscQuery
    this.oscService = oscService
    this.addonInstance = addonInstance
    this.listeners = new Map<string, (value: number) => void>()
    this.dispatchHandler = null
    this.onLeashActivate = null
    this.onLeashDeactivate = null
  }
  listen(): void {
    // Register listeners for all leashes
    this.listenLeash(this.leashes)
    this.listenParam(this.leashes[0])
  }
  listenLeash(leashCollection: Leash[]): void {
    for (const leash of leashCollection) {
      // Physbone Stretch Value
      const stretchAddress = `/avatar/parameters/${leash.Name}_Stretch`
      this.registerListener(stretchAddress, (value) => {
        leash.Stretch = value
      })
      // Physbone Grab Status
      const grabbedAddress = `/avatar/parameters/${leash.Name}_IsGrabbed`
      debug.info(`Registering OSC listener for grab detection: ${grabbedAddress}`)
      this.registerListener(grabbedAddress, (value) => {
        this.updateGrabbed(leash, value)
      })
      // Optional: Physbone Pose Status
      // const posedAddress = `/avatar/parameters/${leash.Name}_IsPosed`
      // this.registerListener(posedAddress, (value) => {
      //   leash.Posed = value
      // })
    }
  }
  listenParam(leash: Leash): void {
    // Z axis
    this.registerListener(`/avatar/parameters/${leash.Z_Positive_ParamName}`, (value) => {
      for (const l of this.leashes) l.Z_Positive = value
    })
    this.registerListener(`/avatar/parameters/${leash.Z_Negative_ParamName}`, (value) => {
      for (const l of this.leashes) l.Z_Negative = value
    })
    // X axis
    this.registerListener(`/avatar/parameters/${leash.X_Positive_ParamName}`, (value) => {
      for (const l of this.leashes) l.X_Positive = value
    })
    this.registerListener(`/avatar/parameters/${leash.X_Negative_ParamName}`, (value) => {
      for (const l of this.leashes) l.X_Negative = value
    })
    // Y axis
    this.registerListener(`/avatar/parameters/${leash.Y_Positive_ParamName}`, (value) => {
      for (const l of this.leashes) l.Y_Positive = value
    })
    this.registerListener(`/avatar/parameters/${leash.Y_Negative_ParamName}`, (value) => {
      for (const l of this.leashes) l.Y_Negative = value
    })
  }
  registerListener(address: string, callback: (value: number) => void): void {
    if (!this.oscQuery) return
    // One handler per address, dispatched from a single 'osc-message'
    // listener. Attaching a listener per address meant every OSC message
    // VRChat emitted (including face tracking at 100+ Hz) ran all of them
    // through a string compare that almost always failed.
    this.listeners.set(address, callback)
    if (!this.dispatchHandler) {
      this.dispatchHandler = (oscData: OscMessageData) => {
        const handler = this.listeners.get(oscData.address)
        if (!handler) return
        try {
          handler(oscData.value)
        } catch (error) {
          debug.error(`Error in OSCLeash listener for ${oscData.address}: ${(error as Error).message}`, {
            address: oscData.address,
            value: oscData?.value,
            stack: (error as Error).stack
          })
        }
      }
      this.oscQuery.on('osc-message', this.dispatchHandler)
    }
  }
  updateGrabbed(currLeash: Leash, value: unknown): void {
    const wasGrabbed = currLeash.Grabbed
    // Ensure we properly interpret the boolean value from OSC
    const isGrabbed = Boolean(value)
    currLeash.Grabbed = isGrabbed
    // Track that this leash has been discovered
    if (this.addonInstance && this.addonInstance.discoveredLeashes) {
      this.addonInstance.discoveredLeashes.add(currLeash.Name)
    }
    if (currLeash.Grabbed && !wasGrabbed) {
      // Leash was just grabbed - start monitoring
      // debug.info(`${currLeash.Name} grabbed - starting active monitoring`)
      currLeash.wasGrabbed = true
      let threadInProgress = false
      for (const leash of this.leashes) {
        if (leash.Name !== currLeash.Name && leash.Active) {
          threadInProgress = true
        }
      }
      if (!threadInProgress && this.onLeashActivate) {
        currLeash.Active = true
        this.onLeashActivate(currLeash)
      }
    } else if (!currLeash.Grabbed && wasGrabbed) {
      // Leash was just released - stop monitoring
      // debug.info(`${currLeash.Name} released - stopping active monitoring`)
      currLeash.wasGrabbed = false
      
      if (this.onLeashDeactivate) {
        this.onLeashDeactivate(currLeash)
      }
    }
  }
  removeAllListeners(): void {
    if (this.oscQuery && this.dispatchHandler) {
      this.oscQuery.off('osc-message', this.dispatchHandler)
    }
    this.dispatchHandler = null
    this.listeners.clear()
  }
}
/**
 * OSC Leash Program - Main processing logic
 */
class OSCLeashProgram {
  oscQuery: EventEmitter | null
  oscService: OscService | null
  addonInstance: OSCLeashAddon | null
  running: boolean
  activeIntervals: Map<string, ReturnType<typeof setInterval>>
  constructor(oscQuery: EventEmitter | null, oscService: OscService | null, addonInstance: OSCLeashAddon | null = null) {
    this.oscQuery = oscQuery
    this.oscService = oscService
    this.addonInstance = addonInstance
    this.running = false
    this.activeIntervals = new Map<string, ReturnType<typeof setInterval>>() // Track active polling intervals
  }
  /**
   * Check if OSC service is available and ready to send messages
   * @returns {boolean} True if OSC service is available and listening
   */
  isOscAvailable(): boolean {
    return !!(this.oscService && this.oscService.isListening === true)
  }
  resetProgram(): void {
    this.running = false
    // Clear all active intervals
    for (const [leashName, intervalId] of this.activeIntervals) {
      clearInterval(intervalId)
      // debug.info(`Stopped monitoring thread for ${leashName}`)
    }
    this.activeIntervals.clear()
  }
  updateProgram(runBool: boolean): void {
    this.running = runBool
  }
  // Start active polling when leash is grabbed
  startLeashMonitoring(leash: Leash): void {
    if (this.activeIntervals.has(leash.Name)) {
      return // Already monitoring this leash
    }
    // Validate that leash is actually grabbed before starting monitoring
    if (!leash.Grabbed) {
      debug.warn(`Attempted to start monitoring ${leash.Name} but it's not grabbed! Ignoring.`)
      return
    }
    // debug.info(`Starting active monitoring thread for ${leash.Name} (Grabbed: ${leash.Grabbed})`)
    const intervalId = setInterval(() => {
      try {
        this.processLeashMovement(leash)
      } catch (error) {
        debug.error(`Error in leash monitoring loop for ${leash.Name}: ${(error as Error).message}`, {
          leashName: leash.Name,
          grabbed: leash.Grabbed,
          active: leash.Active,
          stack: (error as Error).stack
        })
        // Don't stop monitoring on error - try to recover on next tick
      }
    }, leash.settings.ActiveDelay)
    this.activeIntervals.set(leash.Name, intervalId)
  }
  // Stop active polling when leash is released
  stopLeashMonitoring(leash: Leash): void {
    const intervalId = this.activeIntervals.get(leash.Name)
    if (intervalId) {
      clearInterval(intervalId)
      this.activeIntervals.delete(leash.Name)
      // debug.info(`Stopped monitoring thread for ${leash.Name}`)
      // Send stop signals (only if OSC is available)
      if (this.isOscAvailable()) {
        this.leashOutput(0.0, 0.0, 0, leash.settings)
      }
      // Reset leash state
      leash.Active = false
      leash.resetMovement()
    }
  }
  processLeashMovement(leash: Leash): void {
    // Only process if leash is grabbed and active
    if (!leash.Grabbed || !leash.Active) {
      debug.info(`Stopping movement processing - Grabbed: ${leash.Grabbed}, Active: ${leash.Active}`)
      this.stopLeashMonitoring(leash)
      return
    }
    // Check if OSC service is still available and listening
    // If OSC is not available, skip this cycle but don't stop monitoring (OSC might come back)
    if (!this.isOscAvailable()) {
      return
    }
    // Double-check that we should actually be processing
    if (!leash.Grabbed) {
      debug.warn(`Process called but leash ${leash.Name} is not grabbed! Stopping monitoring.`)
      this.stopLeashMonitoring(leash)
      return
    }
    if (!leash.settings.Logging) {
      // In browser context, we'd clear console, but in Node we just log status
    } else {
      leash.printDirections()
    }
    // Movement Math
    const outputMultiplier = leash.Stretch * leash.settings.StrengthMultiplier
    let VerticalOutput = this.clamp((leash.Z_Positive - leash.Z_Negative) * outputMultiplier)
    let HorizontalOutput = this.clamp((leash.X_Positive - leash.X_Negative) * outputMultiplier)
    const Y_Combined = leash.Y_Positive + leash.Y_Negative
    // Up/Down Deadzone - stops movement if pulled too high or low
    if (Y_Combined >= leash.settings.UpDownDeadzone) {
      VerticalOutput = 0.0
      HorizontalOutput = 0.0
    }
    // Up/Down Compensation
    if (leash.settings.UpDownCompensation !== 0) {
      const Y_Modifier = this.clamp(1.0 - (Y_Combined * leash.settings.UpDownCompensation))
      if (Y_Modifier !== 0.0) {
        VerticalOutput /= Y_Modifier
        HorizontalOutput /= Y_Modifier
      }
    }

    // Process movement based on stretch
    let runType = 0
    if (leash.Stretch > leash.settings.RunDeadzone) {
      // Running
      runType = 1
      this.leashOutput(VerticalOutput, HorizontalOutput, 1, leash.settings)
    } else if (leash.Stretch > leash.settings.WalkDeadzone) {
      // Walking
      runType = 0
      this.leashOutput(VerticalOutput, HorizontalOutput, 0, leash.settings)
    } else {
      // Not stretched enough to move
      this.leashOutput(0.0, 0.0, 0, leash.settings)
    }

    // Send real-time movement data to frontend
    this.notifyMovementUpdate(leash, VerticalOutput, HorizontalOutput, 0)
  }

  notifyMovementUpdate(leash: Leash, vertical: number, horizontal: number, run: number): void {
    // Send movement data via callback for real-time display
    if (typeof this.addonInstance?.onMovementUpdate === 'function') {
      try {
        this.addonInstance.onMovementUpdate({
          vertical: vertical,
          horizontal: horizontal,
          run: run,
          physboneData: {
            stretch: leash.Stretch,
            grabbed: leash.Grabbed,
            zPos: leash.Z_Positive,
            zNeg: leash.Z_Negative,
            xPos: leash.X_Positive,
            xNeg: leash.X_Negative,
            yPos: leash.Y_Positive,
            yNeg: leash.Y_Negative
          }
        })
      } catch (error) {
        debug.error(`Error in movement update callback: ${(error as Error).message}`, {
          leashName: leash.Name,
          stack: (error as Error).stack
        })
      }
    }
  }
  // Legacy method for compatibility - now just starts monitoring
  async leashRun(leash: Leash): Promise<void> {
    if (!leash.Active) {
      return
    }
    // Start monitoring this leash
    this.startLeashMonitoring(leash)
  }
  leashOutput(vert: number, hori: number, runType: number, settings: OSCLeashConfig): void {
    // Check if OSC service is available before attempting to send
    if (!this.isOscAvailable()) {
      return
    }
    try {
      // Send OSC messages to VRChat
      this.oscService!.sendMessage('/input/Vertical', vert, 'f')
      this.oscService!.sendMessage('/input/Horizontal', hori, 'f')
      this.oscService!.sendMessage('/input/Run', runType, 'i')
    } catch (error) {
      debug.error(`Error sending leash output OSC messages: ${(error as Error).message}`, {
        vertical: vert,
        horizontal: hori,
        runType,
        stack: (error as Error).stack
      })
    }
  }
  clamp(n: number): number {
    return Math.max(-1.0, Math.min(n, 1.0))
  }
  delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }
}
/**
 * OSCLeash Addon - Main container class
 */
class OSCLeashAddon {
  enabled: boolean
  oscQuery: EventEmitter | null
  oscService: OscService | null
  config: LeashConfig
  settings: OSCLeashConfig
  leashes: Leash[]
  discoveredLeashes: Set<string>
  packageController: OSCPackageController | null
  program: OSCLeashProgram | null
  onStatusChange: ((status: unknown) => void) | null
  onMovementUpdate: ((data: unknown) => void) | null
  _localOnlyAddresses: string[]
  _localOnlyOwner: EventEmitter | null
  constructor() {
    this.enabled = false
    this.oscQuery = null
    this.oscService = null
    this.config = this.loadConfig()
    this.settings = new OSCLeashConfig(this.config)
    this.leashes = []
    this.discoveredLeashes = new Set<string>() // Track which leashes have been detected
    this.packageController = null
    this.program = null
    this.onStatusChange = null // Callback for status changes
    this.onMovementUpdate = null // Callback for movement updates
    this._localOnlyAddresses = []
    this._localOnlyOwner = null
    
    debug.info('OSCLeash addon initialized')
  }
  /**
   * Set callback for status changes (enabled/disabled)
   * @param {Function} callback - Called with status object
   */
  setStatusChangeCallback(callback: (status: unknown) => void): void {
    this.onStatusChange = callback
  }
  /**
   * Set callback for movement updates
   * @param {Function} callback - Called with movement data
   */
  setMovementCallback(callback: (data: unknown) => void): void {
    this.onMovementUpdate = callback
  }
  /**
   * Notify listeners of status change
   */
  notifyStatusChange(): void {
    if (typeof this.onStatusChange === 'function') {
      this.onStatusChange(this.getStatus())
    }
  }

  loadConfig(): LeashConfig {
    try {
      const oscLeashConfig = configManager.getOSCLeashConfig()
      if (oscLeashConfig) {
        debug.info('OSCLeash config loaded from config manager')
        return oscLeashConfig
      }
    } catch (error) {
      debug.logError(`Failed to load OSCLeash config: ${(error as Error).message}`)
    }
    return { ...DefaultConfig }
  }

  saveConfig(): boolean {
    try {
      const config = this.settings.toJSON()
      configManager.updateOSCLeashConfig(config as unknown as Record<string, unknown>)
      debug.info('OSCLeash config saved via config manager')
      return true
    } catch (error) {
      debug.logError(`Failed to save OSCLeash config: ${(error as Error).message}`)
      return false
    }
  }

  isEnabled(): boolean {
    return this.enabled
  }

  /**
   * Addresses that must never reach the server.
   *
   * Enumerating only the configured leash names was not enough: VRChat
   * avatars carry physbone ("leash") parameters whose names are not in the
   * config, and every one of them streams a high-rate float. A leash address
   * that is not local-only is forwarded to the server, counted by the rate
   * monitor, and eventually suppressed — which is what made the client's own
   * leash inputs get flagged as spam.
   *
   * The wildcard covers every `Leash_*` address regardless of its name, and
   * the explicit list still covers the configured names and the directional
   * parameters in case a user renamed them.
   */
  _buildLocalOnlyAddresses(): string[] {
    const addresses: string[] = []
    // Catch-all for any physbone parameter, whatever the avatar calls it.
    addresses.push('/avatar/parameters/Leash_*')
    // The configured names, in case they do not use the Leash_ prefix.
    for (const leashName of this.settings.Leashes) {
      addresses.push(`/avatar/parameters/${leashName}_Stretch`)
      addresses.push(`/avatar/parameters/${leashName}_IsGrabbed`)
      addresses.push(`/avatar/parameters/${leashName}_Angle`)
    }
    const dir = this.settings.DirectionalParameters
    addresses.push(`/avatar/parameters/${dir.Z_Positive_Param}`)
    addresses.push(`/avatar/parameters/${dir.Z_Negative_Param}`)
    addresses.push(`/avatar/parameters/${dir.X_Positive_Param}`)
    addresses.push(`/avatar/parameters/${dir.X_Negative_Param}`)
    addresses.push(`/avatar/parameters/${dir.Y_Positive_Param}`)
    addresses.push(`/avatar/parameters/${dir.Y_Negative_Param}`)
    return addresses
  }

  start(oscQuery: EventEmitter | null = null, oscService: OscService | null = null): boolean {
    if (!oscQuery) {
      debug.logError('Cannot start OSCLeash: No OSC-Query service provided')
      return false
    }
    if (!oscService) {
      debug.logError('Cannot start OSCLeash: No OSC service provided for sending')
      return false
    }

    if (this.enabled) {
      debug.warn('OSCLeash addon already running')
      return true
    }

    this.oscQuery = oscQuery
    this.oscService = oscService
    this.enabled = true

    try {
      // Create leashes
      this.leashes = []
      for (const leashName of this.settings.Leashes) {
        const leash = new Leash(leashName, this.settings.DirectionalParameters, this.settings)
        this.leashes.push(leash)
      }

      if (this.leashes.length === 0) {
        throw new Error("No leashes configured. Please update config.")
      }

      // Create program
      this.program = new OSCLeashProgram(this.oscQuery, this.oscService, this)

      // Create package controller
      this.packageController = new OSCPackageController(this.leashes, this.oscQuery, this.oscService, this)
      this.packageController.onLeashActivate = (leash) => {
        this.program!.leashRun(leash)
      }
      this.packageController.onLeashDeactivate = (leash) => {
        this.program!.stopLeashMonitoring(leash)
      }
      this.packageController.listen()

      // Register all leash addresses as local-only so they are never forwarded to the server
      this._localOnlyAddresses = this._buildLocalOnlyAddresses()
      // Capture the instance we registered against so stop() unregisters
      // from the same object even if this.oscQuery was replaced since.
      this._localOnlyOwner = this.oscQuery
      for (const addr of this._localOnlyAddresses) {
        (this.oscQuery as any).addLocalOnlyAddress?.(addr)
      }

      // Do NOT automatically set leash as active - wait for OSC grab detection
      // this.leashes[0].Active = true // REMOVED - leashes should only be active when grabbed
      
      debug.info('OSCLeash initialized - all leashes in idle state, waiting for grab detection via OSC-Query...')
      this.settings.printInfo()
      debug.info('OSCLeash addon started, awaiting input...')
      this.notifyStatusChange() // Notify UI of status change
      return true
    } catch (error) {
      debug.logError(`Failed to start OSCLeash: ${(error as Error).message}`)
      this.enabled = false
      this.notifyStatusChange() // Notify UI of failure
      return false
    }
  }

  stop(): void {
    if (!this.enabled) {
      return
    }

    this.enabled = false

    // Stop all monitoring threads
    if (this.program) {
      this.program.resetProgram()
    }

    // Stop all active leashes
    for (const leash of this.leashes) {
      leash.Active = false
      leash.Grabbed = false
      leash.resetMovement()
    }

    // Send stop signals only if OSC is available
    try {
      if (this.program && this.oscService && this.oscService.isListening) {
        this.program.leashOutput(0.0, 0.0, 0, this.settings)
      }
    } catch (error) {
      debug.warn(`OSCLeash: Could not send stop signals during shutdown: ${(error as Error).message}`)
    }

    // Remove listeners
    if (this.packageController) {
      this.packageController.removeAllListeners()
      this.packageController = null
    }

    // Unregister local-only addresses so forwarding resumes if the addon is restarted
    const localOnlyOwner = this._localOnlyOwner ?? this.oscQuery
    for (const addr of this._localOnlyAddresses) {
      (localOnlyOwner as any)?.removeLocalOnlyAddress?.(addr)
    }
    this._localOnlyAddresses = []
    this._localOnlyOwner = null

    this.program = null
    this.leashes = []
    this.discoveredLeashes.clear() // Clear discovered leashes when stopping

    debug.info('OSCLeash addon stopped')
    this.notifyStatusChange() // Notify UI of status change
  }

  updateConfig(newConfig: LeashConfig): boolean {
    try {
      const wasEnabled = this.enabled
      
      // Stop if running
      if (wasEnabled) {
        this.stop()
      }

      // Update settings
      this.settings.setSettings(newConfig)
      this.config = this.settings.toJSON()
      this.saveConfig()

      // Restart if it was enabled
      if (wasEnabled && this.oscQuery && this.oscService) {
        this.start(this.oscQuery, this.oscService)
      }

      debug.info('OSCLeash config updated')
      return true
    } catch (error) {
      debug.logError(`Failed to update OSCLeash config: ${(error as Error).message}`)
      return false
    }
  }

  getConfig(): LeashConfig {
    return this.settings.toJSON()
  }

  getStatus(): unknown {
    // Return all discovered leashes, not just grabbed ones
    const discoveredLeashes = this.leashes.filter(l => 
      this.discoveredLeashes.has(l.Name)
    ).map(l => ({
      name: l.Name,
      stretch: l.Stretch,
      grabbed: l.Grabbed,
      // Include all movement data for display
      zPos: l.Z_Positive,
      zNeg: l.Z_Negative,
      xPos: l.X_Positive,
      xNeg: l.X_Negative,
      yPos: l.Y_Positive,
      yNeg: l.Y_Negative
    }))
    // Keep activeLeashes for backward compatibility
    const activeLeashes = this.leashes.filter(l => l.Grabbed).map(l => ({
      name: l.Name,
      stretch: l.Stretch,
      grabbed: l.Grabbed,
      // Include all movement data for display
      zPos: l.Z_Positive,
      zNeg: l.Z_Negative,
      xPos: l.X_Positive,
      xNeg: l.X_Negative,
      yPos: l.Y_Positive,
      yNeg: l.Y_Negative
    }))

    // Calculate current movement output if any leash is active
    let movementData = { vertical: 0, horizontal: 0, run: 0 }
    
    if (activeLeashes.length > 0 && this.program) {
      const activeLeash = this.leashes.find(l => l.Grabbed && l.Active)
      if (activeLeash) {
        // Calculate movement based on current leash state (similar to processLeashMovement)
        const outputMultiplier = activeLeash.Stretch * this.settings.StrengthMultiplier
        const vertical = this.clamp((activeLeash.Z_Positive - activeLeash.Z_Negative) * outputMultiplier)
        const horizontal = this.clamp((activeLeash.X_Positive - activeLeash.X_Negative) * outputMultiplier)
        
        // Apply up/down deadzone
        const Y_Combined = activeLeash.Y_Positive + activeLeash.Y_Negative
        if (Y_Combined >= this.settings.UpDownDeadzone) {
          movementData.vertical = 0
          movementData.horizontal = 0
        } else {
          movementData.vertical = vertical
          movementData.horizontal = horizontal
        }
        
        // Determine run state
        if (activeLeash.Stretch > this.settings.RunDeadzone) {
          movementData.run = 1 // Running
        } else if (activeLeash.Stretch > this.settings.WalkDeadzone) {
          movementData.run = 0 // Walking
        } else {
          movementData.run = 0 // Not moving
        }
      }
    }

    return {
      enabled: this.enabled,
      leashCount: this.leashes.length,
      activeLeashes: activeLeashes,
      discoveredLeashes: discoveredLeashes,
      movementData: movementData,
      config: this.settings.toJSON()
    }
  }

  clamp(n: number): number {
    return Math.max(-1.0, Math.min(n, 1.0))
  }
}

export default OSCLeashAddon
