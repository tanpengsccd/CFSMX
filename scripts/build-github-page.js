#!/usr/bin/env node
import { build } from 'vite'

// 与 Worker 共用环境注入，避免重复背景样式。保留静态首页和相对资源路径。
await build({ base: './' })

import { generateVisitorManifest } from './visitor-manifest.js'
generateVisitorManifest('dist')
