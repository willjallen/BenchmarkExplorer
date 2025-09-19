# Auto add any subdirectory that contains a CMakeLists.txt
file(GLOB CHILD_DIRS RELATIVE "${CMAKE_CURRENT_SOURCE_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/*")

foreach(CHILD IN LISTS CHILD_DIRS)
  if (IS_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/${CHILD}")
    if (EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/${CHILD}/CMakeLists.txt")
      add_subdirectory("${CHILD}")
    endif()
  endif()
endforeach()
