#!/usr/bin/env ruby
# add_share_extension.rb
# Adds the PontabiShare extension target to Pontabi.xcodeproj
# and wires SharedDefaults.swift/.m into the main Pontabi target if missing.

require 'xcodeproj'

IOS_DIR = File.expand_path('..', __dir__)
PROJECT_PATH = File.join(IOS_DIR, 'Pontabi.xcodeproj')

project = Xcodeproj::Project.open(PROJECT_PATH)
main_target = project.targets.find { |t| t.name == 'Pontabi' }
abort("ERROR: Main target 'Pontabi' not found") unless main_target

# ──────────────────────────────────────────────
# 1. Wire SharedDefaults into the main target if missing
# ──────────────────────────────────────────────
main_sources = main_target.source_build_phase
pontabi_group = project.main_group.children.find { |g| g.display_name == 'Pontabi' }

%w[SharedDefaults.swift SharedDefaults.m].each do |filename|
  disk_path = File.join(IOS_DIR, 'Pontabi', filename)
  next unless File.exist?(disk_path)

  # The Pontabi group has path=nil, so children use paths like "Pontabi/AppDelegate.swift"
  group_relative_path = "Pontabi/#{filename}"

  # Check if already referenced in the Sources build phase
  already = main_sources.files.any? { |bf|
    bf.file_ref && (bf.file_ref.path == group_relative_path || bf.file_ref.path == filename)
  }
  if already
    puts "✓ #{filename} already in Pontabi Sources"
    next
  end

  # Find or create file reference in the Pontabi group
  file_ref = pontabi_group&.children&.find { |f|
    f.respond_to?(:path) && (f.path == group_relative_path || f.path == filename)
  }
  unless file_ref
    file_ref = pontabi_group.new_file(group_relative_path)
    file_ref.source_tree = '<group>'
    puts "  Added file reference for #{filename}"
  end

  main_target.source_build_phase.add_file_reference(file_ref)
  puts "✓ Added #{filename} to Pontabi Sources build phase"
end

# ──────────────────────────────────────────────
# 2. Create PontabiShare group referencing existing files
# ──────────────────────────────────────────────
share_group = project.main_group.children.find { |g| g.display_name == 'PontabiShare' }
unless share_group
  share_group = project.main_group.new_group('PontabiShare', 'PontabiShare')
  puts "✓ Created PontabiShare group"
end

# Add files to the group
share_files = {}
%w[ShareViewController.swift Info.plist PontabiShare.entitlements].each do |filename|
  disk_path = File.join(IOS_DIR, 'PontabiShare', filename)
  next unless File.exist?(disk_path)

  existing = share_group.children.find { |f| f.respond_to?(:path) && f.path == filename }
  if existing
    share_files[filename] = existing
    puts "  #{filename} already in PontabiShare group"
  else
    ref = share_group.new_file(filename)
    share_files[filename] = ref
    puts "  Added #{filename} to PontabiShare group"
  end
end

# ──────────────────────────────────────────────
# 3. Create PontabiShare native target
# ──────────────────────────────────────────────
existing_ext = project.targets.find { |t| t.name == 'PontabiShare' }
if existing_ext
  puts "⚠  PontabiShare target already exists, skipping creation"
  ext_target = existing_ext
else
  ext_target = project.new_target(
    :app_extension,
    'PontabiShare',
    :ios,
    '16.0'
  )
  puts "✓ Created PontabiShare target"
end

# ──────────────────────────────────────────────
# 4. Add ShareViewController.swift to the extension's Sources phase
# ──────────────────────────────────────────────
swift_ref = share_files['ShareViewController.swift']
if swift_ref
  already_in_ext = ext_target.source_build_phase.files.any? { |bf|
    bf.file_ref && bf.file_ref.path == 'ShareViewController.swift'
  }
  unless already_in_ext
    ext_target.source_build_phase.add_file_reference(swift_ref)
    puts "✓ Added ShareViewController.swift to PontabiShare Sources"
  end
end

# ──────────────────────────────────────────────
# 5. Set build settings for Debug and Release
# ──────────────────────────────────────────────
common_settings = {
  'PRODUCT_BUNDLE_IDENTIFIER' => 'com.pontabi.app.share',
  'DEVELOPMENT_TEAM' => 'V4BB662WY5',
  'CODE_SIGN_STYLE' => 'Automatic',
  'SWIFT_VERSION' => '5.0',
  'IPHONEOS_DEPLOYMENT_TARGET' => '16.0',
  'INFOPLIST_FILE' => 'PontabiShare/Info.plist',
  'CODE_SIGN_ENTITLEMENTS' => 'PontabiShare/PontabiShare.entitlements',
  'TARGETED_DEVICE_FAMILY' => '1,2',
  'GENERATE_INFOPLIST_FILE' => 'NO',
  'CURRENT_PROJECT_VERSION' => '1',
  'MARKETING_VERSION' => '1.0',
  'SKIP_INSTALL' => 'YES',
  'PRODUCT_NAME' => 'PontabiShare',
}

ext_target.build_configurations.each do |config|
  common_settings.each do |key, value|
    config.build_settings[key] = value
  end
  puts "✓ Set build settings for #{config.name}"
end

# ──────────────────────────────────────────────
# 6. Add extension as dependency of the main target
# ──────────────────────────────────────────────
already_dep = main_target.dependencies.any? { |d| d.target == ext_target }
unless already_dep
  main_target.add_dependency(ext_target)
  puts "✓ Added PontabiShare as dependency of Pontabi"
end

# ──────────────────────────────────────────────
# 7. Add "Embed Foundation Extensions" copy phase
# ──────────────────────────────────────────────
embed_phase = main_target.copy_files_build_phases.find { |p| p.name == 'Embed Foundation Extensions' }
unless embed_phase
  embed_phase = main_target.new_copy_files_build_phase('Embed Foundation Extensions')
  embed_phase.dst_subfolder_spec = '13' # PlugIns
  puts "✓ Created 'Embed Foundation Extensions' copy phase"
end

# Add the .appex product to the copy phase
product_ref = ext_target.product_reference
already_embedded = embed_phase.files.any? { |bf| bf.file_ref == product_ref }
unless already_embedded
  build_file = embed_phase.add_file_reference(product_ref)
  # Set RemoveHeadersOnCopy attribute
  build_file.settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
  puts "✓ Added PontabiShare.appex to Embed Foundation Extensions"
end

# ──────────────────────────────────────────────
# 8. Save the project
# ──────────────────────────────────────────────
project.save
puts "\n✅ Project saved successfully!"
